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
  const res = await fetcher(url, { signal });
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

const slug = (text: string) =>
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

/** Gera o PDF; se o logo não puder ser desenhado (imagem corrompida, SVG inválido), gera de novo só com o texto da marca. */
export async function officialPdfBuffer(snapshot: OfficialSnapshot, revision: PdfRevision, branding: PdfBranding, log?: LiveLogger): Promise<Buffer> {
  try {
    return await renderPdf(buildOfficialPdfDoc(snapshot, revision, branding));
  } catch (err) {
    if (!branding.logo) throw err;
    log?.warn({ err }, 'logo inválido no PDF do resultado oficial; usando o nome da marca');
    return renderPdf(buildOfficialPdfDoc(snapshot, revision, { ...branding, logo: null }));
  }
}

// ─── Serviço das rotas ──────────────────────────────────────────────────────────────────────────

export interface OfficialFile {
  fileName: string;
  contentType: string;
  body: Buffer;
}

export interface OfficialFileOptions {
  fetcher?: Fetcher;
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
 * versão da marca (`settings.updatedAt`) e estado da revisão (a marca d'água muda quando ela é reaberta ou
 * quando sai a seguinte).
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
  const key = `${row.id}|${format}|${settings?.updatedAt.getTime() ?? 0}|${state}`;
  const cached = cache.get(key);
  if (cached) return { fileName, contentType, body: cached };

  let cacheable = true;
  let body: Buffer;
  if (format === 'xlsx') {
    body = await buildOfficialXlsx(snapshot, revision);
  } else {
    const brand = settings ?? DEFAULT_BRANDING;
    const logo = await fetchLogo(brand.logoUrl, opts.fetcher);
    // Falha passageira do logo não fica guardada: a próxima chamada tenta de novo.
    cacheable = brand.logoUrl === null || logo !== null;
    body = await officialPdfBuffer(
      snapshot,
      revision,
      { brandName: brand.brandName, primaryColor: brand.primaryColor, logo, nameMode: brand.publicNameDisplay },
      opts.log,
    );
  }
  if (cacheable) cache.set(key, body);
  return { fileName, contentType, body };
}
