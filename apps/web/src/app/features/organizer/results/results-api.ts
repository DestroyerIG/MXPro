import { HttpClient } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import type { CategoryDayDetailDto, CategoryDaySummaryDto, EnduroGridDto, OfficialRevisionDto, SaveEnduroTimesRequest } from '@mxpro/shared';
import { firstValueFrom } from 'rxjs';
import { downloadFile } from '../../../core/http/download';
import { EVENTS_URL } from '../events/events-api';

export const resultsUrl = (eventId: string) => `${EVENTS_URL}/${eventId}/results`;
export const categoryDayUrl = (eventId: string, eventCategoryId: string, day: string) => `${resultsUrl(eventId)}/${eventCategoryId}/${day}`;
export const officialFileUrl = (eventId: string, officialResultId: string, format: OfficialFormat) =>
  `${EVENTS_URL}/${eventId}/official-results/${officialResultId}.${format}`;
export const enduroGridUrl = (eventId: string, eventCategoryId: string, day: string) => `${EVENTS_URL}/${eventId}/enduro/${eventCategoryId}/${day}`;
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

  // ─── Enduro: grade de tempos digitados ───
  enduroGrid(eventId: string, eventCategoryId: string, day: string): Promise<EnduroGridDto> {
    return firstValueFrom(this.http.get<EnduroGridDto>(enduroGridUrl(eventId, eventCategoryId, day)));
  }
  /** Grava um lote de tempos; a API responde com a grade já recalculada (a classificação não é refeita no front). */
  saveEnduroTimes(eventId: string, eventCategoryId: string, day: string, body: SaveEnduroTimesRequest): Promise<EnduroGridDto> {
    return firstValueFrom(this.http.post<EnduroGridDto>(`${enduroGridUrl(eventId, eventCategoryId, day)}/times`, body));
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
   * Por isso o arquivo vem pelo HttpClient como `Blob` (ver `downloadFile`, em core/http/download.ts), e cada
   * categoria, dia e revisão sai com o nome que o servidor manda no `content-disposition`.
   */
  downloadOfficial(eventId: string, officialResultId: string, format: OfficialFormat): Promise<void> {
    return downloadFile(this.http, officialFileUrl(eventId, officialResultId, format), `resultado-oficial.${format}`);
  }
}
