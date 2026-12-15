import { z } from 'zod';
import { AppError } from '../errors.ts';

/**
 * Onde ficam os MP3 do telão (ADR 0015): Supabase Storage, atrás de uma interface (os testes usam uma versão
 * simulada). O navegador do organizador envia o arquivo direto para lá, com um endereço temporário criado aqui;
 * a chave secreta nunca sai da API.
 */
export interface MusicStorage {
  /** Endereço temporário (2 h) para um PUT do navegador. */
  createUploadUrl(path: string): Promise<string>;
  /** Tamanho total e primeiros bytes; null se o arquivo não existe. */
  inspect(path: string): Promise<{ sizeBytes: number; head: Uint8Array } | null>;
  remove(paths: string[]): Promise<void>;
  publicUrl(path: string): string;
}

export interface MusicStorageConfig {
  /** Endereço do projeto, sem barra no fim. */
  url: string;
  secretKey: string;
  bucket: string;
}

const TIMEOUT_MS = 10_000;
/** O bastante para reconhecer um MP3. */
const HEAD_BYTES = 16;

const unavailable = () => new AppError(502, 'MUSIC_STORAGE_UNAVAILABLE', 'O armazenamento de músicas não respondeu. Tente de novo.');

const signedUploadSchema = z.object({ url: z.string().startsWith('/') });

/** Lê só o começo do corpo e larga o resto (o servidor pode ignorar o `Range` e mandar o arquivo inteiro). */
async function readHead(res: Response): Promise<Uint8Array> {
  const reader = res.body?.getReader();
  if (!reader) return new Uint8Array();
  const bytes: number[] = [];
  while (bytes.length < HEAD_BYTES) {
    const { done, value } = await reader.read();
    if (done) break;
    bytes.push(...value.subarray(0, HEAD_BYTES - bytes.length));
  }
  await reader.cancel();
  return new Uint8Array(bytes);
}

/** O que deu errado, para o log: chave recusada (HTTP 401/403), bucket errado (404) ou rede. Nunca a chave. */
export interface MusicStorageFailure {
  operation: string;
  reason: string;
}

export function createSupabaseMusicStorage(
  { url, secretKey, bucket }: MusicStorageConfig,
  fetchFn: typeof fetch = fetch,
  onFailure: (failure: MusicStorageFailure) => void = () => undefined,
): MusicStorage {
  const base = `${url}/storage/v1`;

  /** O erro original não segue adiante: poderia levar a chave para o log ou para a resposta. */
  async function call<T>(path: string, init: { method: string; headers?: Record<string, string>; body?: string }, use: (res: Response) => Promise<T>): Promise<T> {
    let status: number | null = null;
    try {
      const res = await fetchFn(`${base}${path}`, {
        ...init,
        headers: { apikey: secretKey, authorization: `Bearer ${secretKey}`, ...init.headers },
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      status = res.status;
      return await use(res);
    } catch (err) {
      onFailure({ operation: init.method, reason: status === null ? (err instanceof Error ? err.name : 'desconhecido') : `HTTP ${status}` });
      throw unavailable();
    }
  }
  const mustBeOk = (res: Response) => {
    if (!res.ok) throw unavailable();
  };

  return {
    createUploadUrl: (path) =>
      call(`/object/upload/sign/${bucket}/${path}`, { method: 'POST' }, async (res) => {
        mustBeOk(res);
        return base + signedUploadSchema.parse(await res.json()).url;
      }),

    inspect: (path) =>
      call(`/object/${bucket}/${path}`, { method: 'GET', headers: { range: `bytes=0-${HEAD_BYTES - 1}` } }, async (res) => {
        // O Supabase responde 400 (e não só 404) para arquivo inexistente.
        if (res.status === 404 || res.status === 400) return null;
        mustBeOk(res);
        const total = res.status === 206 ? res.headers.get('content-range')?.split('/')[1] : res.headers.get('content-length');
        const sizeBytes = Number(total ?? NaN);
        if (!Number.isInteger(sizeBytes)) throw unavailable();
        return { sizeBytes, head: await readHead(res) };
      }),

    remove: async (paths) => {
      if (paths.length === 0) return;
      await call(`/object/${bucket}`, { method: 'DELETE', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ prefixes: paths }) }, async (res) => mustBeOk(res));
    },

    publicUrl: (path) => `${base}/object/public/${bucket}/${path}`,
  };
}

/** Etiqueta ID3 ou quadro MPEG Layer III (o AAC começa parecido, mas com outra camada). */
export function isMp3(head: Uint8Array): boolean {
  const [b0 = 0, b1 = 0, b2 = 0] = head;
  if (b0 === 0x49 && b1 === 0x44 && b2 === 0x33) return true;
  return b0 === 0xff && (b1 & 0xe0) === 0xe0 && ((b1 >> 1) & 3) === 1;
}
