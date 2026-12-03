import { HttpErrorResponse } from '@angular/common/http';
import type { ApiErrorBody } from '@mxpro/shared';

/** Erro da API já separado: mensagem geral e mensagens por campo (`details`). */
export interface ApiProblem {
  message: string;
  fields: Record<string, string>;
}

export const OFFLINE_MESSAGE = 'Sem conexão com o servidor. Verifique a internet e tente de novo.';

/**
 * A chamada nem chegou à API? Sem service worker, o navegador dá status 0. Com o service worker do PWA
 * ativo, um fetch que falha volta como 504 SEM corpo (ou com corpo que não é o JSON `{ code, message }` da
 * API). Decisão: reconhecer esse 504 aqui em vez de mandar `ngsw-bypass` em toda chamada /api: funciona com
 * qualquer intermediário (o proxy também devolve 504 quando a API está fora) e não depende da config do SW.
 */
export function isOfflineError(err: unknown): boolean {
  if (!(err instanceof HttpErrorResponse)) return false;
  if (err.status === 0) return true;
  const body = err.error as { code?: unknown } | null | undefined;
  return err.status === 504 && (body === null || body === undefined || typeof body !== 'object' || typeof body.code !== 'string');
}

/** Converte qualquer falha de chamada numa mensagem para a tela (a API já responde em português). */
export function toApiProblem(err: unknown): ApiProblem {
  if (!(err instanceof HttpErrorResponse)) return { message: 'Algo deu errado. Tente de novo.', fields: {} };
  if (isOfflineError(err)) return { message: OFFLINE_MESSAGE, fields: {} };
  const body = err.error as Partial<ApiErrorBody> | null;
  const details = Array.isArray(body?.details) ? (body.details as { field?: unknown; message?: unknown }[]) : [];
  const fields: Record<string, string> = {};
  for (const d of details) {
    if (typeof d.field === 'string' && typeof d.message === 'string' && !(d.field in fields)) fields[d.field] = d.message;
  }
  const message =
    err.status < 500 && typeof body?.message === 'string' ? body.message : 'Não foi possível concluir agora. Tente de novo em instantes.';
  return { message, fields };
}

/** Código do erro da API (`UNRESOLVED_PASSES`, `CATEGORY_DAY_OFFICIAL`…), para a tela reagir a um caso; nulo se não houver. */
export function apiErrorCode(err: unknown): string | null {
  if (!(err instanceof HttpErrorResponse) || isOfflineError(err)) return null;
  const body = err.error as Partial<ApiErrorBody> | null;
  return typeof body?.code === 'string' ? body.code : null;
}
