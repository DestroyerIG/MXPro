import { type PrismaClient, SETTINGS_ID } from '@mxpro/db';
import { DEFAULT_BRANDING, type OfficialSnapshot } from '@mxpro/shared';
import { AppError } from '../errors.ts';
import type { LiveLogger } from '../live/live-heat.service.ts';
import { type PdfBranding, type PdfLogo, type PdfRevision, buildOfficialPdfDoc, renderPdf } from './official-pdf.ts';
import { buildOfficialXlsx } from './official-xlsx.ts';

/**
 * Arquivos do resultado oficial (spec §5.6): gerados sob demanda a partir do snapshot congelado, com um cache
 * pequeno em memória (sempre recalculável), a busca do logo do contratante e o nome do arquivo.
 */

export type OfficialFileFormat = 'pdf' | 'xlsx';

export const CONTENT_TYPE: Record<OfficialFileFormat, string> = {
  pdf: 'application/pdf',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
};

const LOGO_TIMEOUT_MS = 3_000;
const LOGO_MAX_BYTES = 1024 * 1024;
const CACHE_ENTRIES = 50;
/** Logo que falhou não é buscado de novo por 5 min (o PDF sai com o nome da marca nesse meio-tempo). */
const LOGO_FAILURE_TTL_MS = 5 * 60_000;

const OFFICIAL_NOT_FOUND = () => new AppError(404, 'OFFICIAL_NOT_FOUND', 'Resultado oficial não encontrado.');

// ─── Cache ──────────────────────────────────────────────────────────────────────────────────────

/** LRU simples: o `Map` guarda a ordem de inserção, então reinserir na leitura deixa o mais usado no fim. */
export class FileCache {
  private readonly entries = new Map<string, Buffer>();

  constructor(private readonly max: number) {}

  get(key: string): Buffer | undefined {
    const value = this.entries.get(key);
    if (value === undefined) return undefined;
    this.entries.delete(key);
    this.entries.set(key, value);
    return value;
  }

  set(key: string, value: Buffer): void {
    this.entries.delete(key);
    this.entries.set(key, value);
    while (this.entries.size > this.max) this.entries.delete(this.entries.keys().next().value!);
  }
}

const cache = new FileCache(CACHE_ENTRIES);

// ─── Logo ───────────────────────────────────────────────────────────────────────────────────────

type Fetcher = (url: string, init?: RequestInit) => Promise<Response>;

const LOGO_KIND: Record<string, PdfLogo['kind']> = { 'image/png': 'png', 'image/jpeg': 'jpeg', 'image/jpg': 'jpeg', 'image/svg+xml': 'svg' };

async function downloadLogo(url: string, fetcher: Fetcher, signal: AbortSignal): Promise<PdfLogo | null> {
  // `redirect: 'error'`: um 3xx poderia levar a busca a um endereço interno da rede da API (SSRF).
  const res = await fetcher(url, { signal, redirect: 'error' });
  if (!res.ok || !res.body) return null;
  const kind = LOGO_KIND[(res.headers.get('content-type') ?? '').split(';')[0]!.trim().toLowerCase()];
  if (!kind) return null;
  if (Number(res.headers.get('content-length') ?? 0) > LOGO_MAX_BYTES) return null;

  // Lê em pedaços e para no limite: um servidor que mente o tamanho não estoura a memória da API.
  const chunks: Uint8Array[] = [];
  let size = 0;
  const reader = res.body.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > LOGO_MAX_BYTES) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
  const bytes = Buffer.concat(chunks);
  if (kind === 'svg') return { kind, data: bytes.toString('utf8') };
  return { kind, data: `data:image/${kind};base64,${bytes.toString('base64')}` };
}

/**
 * Busca o logo para o PDF: até 3 s e 1 MB, só PNG/JPEG/SVG pelo `content-type`. Qualquer falha devolve null
 * (o PDF sai com o nome da marca em texto; logo quebrado nunca derruba o resultado oficial).
 */
export async function fetchLogo(url: string | null, fetcher: Fetcher = fetch): Promise<PdfLogo | null> {
  if (!url) return null;
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<null>((resolve) => {
    timer = setTimeout(() => {
      controller.abort();
      resolve(null);
    }, LOGO_TIMEOUT_MS);
  });
  try {
    return await Promise.race([downloadLogo(url, fetcher, controller.signal), timeout]);
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

// ─── Nome do arquivo e PDF com fallback ─────────────────────────────────────────────────────────

export const slug = (text: string) =>
  text
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');

/** `resultado-<evento>-<categoria>-<dia>-rev<N>.<ext>`, sem acento (seguro no `Content-Disposition`). */
export function officialFileName(snapshot: OfficialSnapshot, revision: number, ext: OfficialFileFormat): string {
  return `resultado-${slug(snapshot.event.name)}-${slug(snapshot.category.name)}-${snapshot.day}-rev${revision}.${ext}`;
}

type Renderer = typeof renderPdf;

/** Gera o PDF; se o logo não puder ser desenhado (imagem corrompida, SVG inválido), gera de novo só com o texto da marca. */
export async function officialPdfBuffer(
  snapshot: OfficialSnapshot,
  revision: PdfRevision,
  branding: PdfBranding,
  log?: LiveLogger,
  render: Renderer = renderPdf,
): Promise<Buffer> {
  try {
    return await render(buildOfficialPdfDoc(snapshot, revision, branding));
  } catch (err) {
    if (!branding.logo) throw err;
    log?.warn({ err }, 'logo inválido no PDF do resultado oficial; usando o nome da marca');
    return render(buildOfficialPdfDoc(snapshot, revision, { ...branding, logo: null }));
  }
}

/**
 * Logo da marca atual, lembrado por (`logoUrl`, `settings.updatedAt`): com sucesso, até a marca mudar; com
 * falha, por 5 min. Assim um servidor de logo fora do ar não segura cada pedido do PDF por 3 s. Só existe uma
 * marca (single-tenant), então basta lembrar a última.
 */
let logoMemo: { key: string; logo: Promise<PdfLogo | null>; expiresAt: number } | null = null;

export function brandLogo(logoUrl: string | null, version: number, fetcher: Fetcher | undefined): Promise<PdfLogo | null> {
  if (!logoUrl) return Promise.resolve(null);
  const key = `${logoUrl}|${version}`;
  const now = Date.now();
  if (logoMemo && logoMemo.key === key && logoMemo.expiresAt > now) return logoMemo.logo;
  const logo = fetchLogo(logoUrl, fetcher);
  const memo = { key, logo, expiresAt: Number.POSITIVE_INFINITY };
  logoMemo = memo;
  void logo.then((result) => {
    if (result === null) memo.expiresAt = Date.now() + LOGO_FAILURE_TTL_MS;
  });
  return logo;
}

/** Gerações em andamento por chave do cache: pedidos simultâneos do mesmo arquivo dividem uma só geração. */
const inFlight = new Map<string, Promise<Buffer>>();

// ─── Serviço das rotas ──────────────────────────────────────────────────────────────────────────

export interface OfficialFile {
  fileName: string;
  contentType: string;
  body: Buffer;
}

export interface OfficialFileOptions {
  fetcher?: Fetcher;
  /** Gerador do PDF (os testes contam as gerações). */
  render?: Renderer;
  log?: LiveLogger;
}

/** Id da revisão vigente (não reaberta) da categoria do catálogo no dia, ou 404 `OFFICIAL_NOT_FOUND`. */
export async function currentOfficialResultId(db: PrismaClient, eventId: string, categoryId: string, day: string): Promise<string> {
  const row = await db.officialResult.findFirst({
    where: { eventId, day, reopenedAt: null, eventCategory: { categoryId } },
    orderBy: { revision: 'desc' },
    select: { id: true },
  });
  if (!row) throw OFFICIAL_NOT_FOUND();
  return row.id;
}

/**
 * PDF ou planilha de uma revisão do evento (404 se a revisão não for dele). O cache é por revisão, formato,
 * versão da marca (`settings.updatedAt`), estado da revisão (a marca d'água muda quando ela é reaberta ou
 * quando sai a seguinte) e, no PDF, se o logo veio.
 */
export async function officialFile(
  db: PrismaClient,
  eventId: string,
  officialResultId: string,
  format: OfficialFileFormat,
  opts: OfficialFileOptions = {},
): Promise<OfficialFile> {
  const row = await db.officialResult.findFirst({
    where: { id: officialResultId, eventId },
    select: { id: true, eventCategoryId: true, day: true, revision: true, officializedAt: true, reopenedAt: true, snapshot: true },
  });
  if (!row) throw OFFICIAL_NOT_FOUND();
  const next = row.reopenedAt
    ? await db.officialResult.findFirst({
        where: { eventCategoryId: row.eventCategoryId, day: row.day, revision: { gt: row.revision } },
        orderBy: { revision: 'asc' },
        select: { revision: true },
      })
    : null;
  const settings = await db.settings.findUnique({ where: { id: SETTINGS_ID } });
  const snapshot = row.snapshot as unknown as OfficialSnapshot;
  const revision: PdfRevision = {
    revision: row.revision,
    officializedAt: row.officializedAt.getTime(),
    reopened: row.reopenedAt !== null,
    supersededBy: next?.revision ?? null,
  };
  const fileName = officialFileName(snapshot, row.revision, format);
  const contentType = CONTENT_TYPE[format];

  const state = revision.reopened ? `R${revision.supersededBy ?? ''}` : 'C';
  const version = settings?.updatedAt.getTime() ?? 0;
  const brand = settings ?? DEFAULT_BRANDING;
  // O logo entra na chave do PDF (`L`/`N`): o PDF gerado sem logo numa falha passageira só vale enquanto a
  // falha é lembrada (5 min). Depois disso o memo busca de novo e, se o logo voltar, sai um PDF novo com ele.
  const logo = format === 'pdf' ? await brandLogo(brand.logoUrl, version, opts.fetcher) : null;
  const key = `${row.id}|${format}|${version}|${state}${format === 'pdf' ? `|${logo ? 'L' : 'N'}` : ''}`;
  const cached = cache.get(key);
  if (cached) return { fileName, contentType, body: cached };

  let pending = inFlight.get(key);
  if (!pending) {
    const generate = async (): Promise<Buffer> => {
      if (format === 'xlsx') return buildOfficialXlsx(snapshot, revision);
      const branding = { brandName: brand.brandName, primaryColor: brand.primaryColor, logo, nameMode: brand.publicNameDisplay };
      return officialPdfBuffer(snapshot, revision, branding, opts.log, opts.render);
    };
    pending = generate()
      .then((body) => {
        cache.set(key, body);
        return body;
      })
      .finally(() => inFlight.delete(key));
    inFlight.set(key, pending);
  }
  return { fileName, contentType, body: await pending };
}
