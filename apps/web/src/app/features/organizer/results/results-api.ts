import { HttpClient } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import type {
  CategoryDaySummaryDto,
  LiveDayDto,
  LiveHeatDto,
  OfficialRevisionDto,
  TimingEventDto,
  UnresolvedGroupDto,
} from '@mxpro/shared';
import { firstValueFrom } from 'rxjs';
import { EVENTS_URL } from '../events/events-api';

export const resultsUrl = (eventId: string) => `${EVENTS_URL}/${eventId}/results`;
export const categoryDayUrl = (eventId: string, eventCategoryId: string, day: string) => `${resultsUrl(eventId)}/${eventCategoryId}/${day}`;
export const officialFileUrl = (eventId: string, officialResultId: string, format: OfficialFormat) =>
  `${EVENTS_URL}/${eventId}/official-results/${officialResultId}.${format}`;
const heatActionUrl = (eventId: string, heatId: string, path: string) => `${EVENTS_URL}/${eventId}/heats/${heatId}/${path}`;

export type OfficialFormat = 'pdf' | 'xlsx';

/** Quem pode receber correção ou vínculo na bateria (espelha `ReviewPerson` da API). */
export interface ReviewPerson {
  registrationId: string;
  raceNumber: string;
  fullName: string;
  team: string | null;
}

/** Lançamento que o organizador pode desfazer (espelha `UndoableEventDto` da API). */
export interface UndoableEvent {
  heatId: string;
  id: string;
  type: TimingEventDto['type'];
  registrationId: string | null;
  raceNumber: string | null;
  at: number;
  reason: string | null;
}

/** Resposta de `GET /api/events/:id/results/:eventCategoryId/:day` (a tela de revisão). */
export interface CategoryDayDetail {
  summary: CategoryDaySummaryDto;
  heats: (LiveHeatDto & { people: ReviewPerson[] })[];
  unresolved: UnresolvedGroupDto[];
  day: LiveDayDto;
  revisions: OfficialRevisionDto[];
  events: UndoableEvent[];
}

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
  detail(eventId: string, eventCategoryId: string, day: string): Promise<CategoryDayDetail> {
    return firstValueFrom(this.http.get<CategoryDayDetail>(categoryDayUrl(eventId, eventCategoryId, day)));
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
   * e clicamos num `<a download>` invisível; a URL é liberada logo depois para não vazar memória.
   */
  async downloadOfficial(eventId: string, officialResultId: string, format: OfficialFormat): Promise<void> {
    const blob = await firstValueFrom(this.http.get(officialFileUrl(eventId, officialResultId, format), { responseType: 'blob' }));
    const url = URL.createObjectURL(blob);
    try {
      const link = document.createElement('a');
      link.href = url;
      link.download = `resultado-oficial.${format}`;
      document.body.appendChild(link);
      link.click();
      link.remove();
    } finally {
      URL.revokeObjectURL(url);
    }
  }
}
