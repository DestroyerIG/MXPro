import { HttpClient, HttpErrorResponse, type HttpResponse } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import type { CategoryDayDetailDto, CategoryDaySummaryDto, OfficialRevisionDto } from '@mxpro/shared';
import { firstValueFrom } from 'rxjs';
import { EVENTS_URL } from '../events/events-api';

export const resultsUrl = (eventId: string) => `${EVENTS_URL}/${eventId}/results`;
export const categoryDayUrl = (eventId: string, eventCategoryId: string, day: string) => `${resultsUrl(eventId)}/${eventCategoryId}/${day}`;
export const officialFileUrl = (eventId: string, officialResultId: string, format: OfficialFormat) =>
  `${EVENTS_URL}/${eventId}/official-results/${officialResultId}.${format}`;
const heatActionUrl = (eventId: string, heatId: string, path: string) => `${EVENTS_URL}/${eventId}/heats/${heatId}/${path}`;

export type OfficialFormat = 'pdf' | 'xlsx';

export interface PenaltyBody {
  registrationId: string;
  penaltyMs: number;
  reason: string;
}
export interface DsqBody {
  registrationId: string;
  reason: string;
}
export interface UndoBody {
  eventId: string;
  reason: string;
}
export interface LinkBody {
  raceNumber: string;
  registrationId: string;
  reason: string;
}
export interface DiscardBody {
  raceNumber: string;
  reason: string;
}

/**
 * Chamadas da API de resultados do organizador (fase 6b). A lista e a revisão leem por aqui; as ações
 * (correções, oficializar, reabrir, baixar) acontecem em resposta a um clique, como no EventsApi.
 */
@Injectable({ providedIn: 'root' })
export class ResultsApi {
  private readonly http = inject(HttpClient);

  list(eventId: string): Promise<CategoryDaySummaryDto[]> {
    return firstValueFrom(this.http.get<CategoryDaySummaryDto[]>(resultsUrl(eventId)));
  }
  detail(eventId: string, eventCategoryId: string, day: string): Promise<CategoryDayDetailDto> {
    return firstValueFrom(this.http.get<CategoryDayDetailDto>(categoryDayUrl(eventId, eventCategoryId, day)));
  }

  // ─── Correções e passagens não identificadas (todas devolvem os ids aceitos) ───
  penalty(eventId: string, heatId: string, body: PenaltyBody): Promise<{ accepted: string[] }> {
    return this.correction(eventId, heatId, 'corrections/penalty', body);
  }
  dsq(eventId: string, heatId: string, body: DsqBody): Promise<{ accepted: string[] }> {
    return this.correction(eventId, heatId, 'corrections/dsq', body);
  }
  undo(eventId: string, heatId: string, body: UndoBody): Promise<{ accepted: string[] }> {
    return this.correction(eventId, heatId, 'corrections/undo', body);
  }
  link(eventId: string, heatId: string, body: LinkBody): Promise<{ accepted: string[] }> {
    return this.correction(eventId, heatId, 'unidentified/link', body);
  }
  discard(eventId: string, heatId: string, body: DiscardBody): Promise<{ accepted: string[] }> {
    return this.correction(eventId, heatId, 'unidentified/discard', body);
  }
  private correction(eventId: string, heatId: string, path: string, body: object): Promise<{ accepted: string[] }> {
    return firstValueFrom(this.http.post<{ accepted: string[] }>(heatActionUrl(eventId, heatId, path), body));
  }

  // ─── Oficializar e reabrir ───
  officialize(eventId: string, eventCategoryId: string, day: string): Promise<OfficialRevisionDto> {
    return firstValueFrom(this.http.post<OfficialRevisionDto>(`${categoryDayUrl(eventId, eventCategoryId, day)}/officialize`, {}));
  }
  reopen(eventId: string, officialResultId: string, reason: string): Promise<OfficialRevisionDto> {
    return firstValueFrom(this.http.post<OfficialRevisionDto>(`${EVENTS_URL}/${eventId}/official-results/${officialResultId}/reopen`, { reason }));
  }

  /**
   * Baixa o PDF ou a planilha de uma revisão. Um `<a href>` simples não serve: a rota exige o cookie de
   * sessão e o interceptor do app, e o download aberto pelo navegador perderia o tratamento de erro.
   * Por isso pedimos o arquivo pelo HttpClient como `Blob`, criamos uma URL temporária (`createObjectURL`)
   * e clicamos num `<a download>` invisível.
   * `observe: 'response'` devolve a resposta inteira (não só o corpo), para lermos o nome do arquivo no
   * `content-disposition`: cada categoria, dia e revisão sai com um nome diferente.
   */
  async downloadOfficial(eventId: string, officialResultId: string, format: OfficialFormat): Promise<void> {
    let res: HttpResponse<Blob>;
    try {
      res = await firstValueFrom(this.http.get(officialFileUrl(eventId, officialResultId, format), { responseType: 'blob', observe: 'response' }));
    } catch (err) {
      throw await withJsonErrorBody(err);
    }
    const url = URL.createObjectURL(res.body ?? new Blob());
    const link = document.createElement('a');
    link.href = url;
    link.download = fileNameFromDisposition(res.headers.get('content-disposition')) ?? `resultado-oficial.${format}`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    // Liberar a URL na hora cancela o download em alguns navegadores: espera o clique ser processado.
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
}

/**
 * Nome do arquivo no `content-disposition`: `filename*=UTF-8''…` (com acento, codificado) vence
 * `filename="…"`. Fica só o nome (sem pastas); nulo se não houver um nome utilizável.
 */
export function fileNameFromDisposition(header: string | null): string | null {
  if (!header) return null;
  const encoded = /filename\*\s*=\s*UTF-8''([^;\s]+)/i.exec(header)?.[1];
  if (encoded) {
    try {
      const name = baseName(decodeURIComponent(encoded.replace(/^"|"$/g, '')));
      if (name) return name;
    } catch {
      // Codificação inválida: tenta o `filename` simples.
    }
  }
  const plain = /filename\s*=\s*(?:"([^"]*)"|([^;]+))/i.exec(header);
  return baseName((plain?.[1] ?? plain?.[2] ?? '').trim());
}

function baseName(name: string): string | null {
  const last = name.split(/[\\/]/).pop()?.trim() ?? '';
  return last && last !== '.' && last !== '..' ? last : null;
}

/**
 * Com `responseType: 'blob'`, o corpo de um erro também chega como `Blob`, e o `toApiProblem` não acharia a
 * mensagem da API. Lemos o texto e, se for o JSON `{ code, message }`, devolvemos o erro com o corpo já lido.
 */
async function withJsonErrorBody(err: unknown): Promise<unknown> {
  if (!(err instanceof HttpErrorResponse) || !(err.error instanceof Blob)) return err;
  try {
    const body: unknown = JSON.parse(await err.error.text());
    return new HttpErrorResponse({ error: body, headers: err.headers, status: err.status, statusText: err.statusText, url: err.url ?? undefined });
  } catch {
    return err;
  }
}
