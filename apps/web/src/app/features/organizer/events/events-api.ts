import { HttpClient } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import type {
  AddEventCategoryRequest,
  AppendEnduroGridRequest,
  CategoryDto,
  CategoryInput,
  ChampionshipDto,
  ChampionshipInput,
  CreateEventRequest,
  CreateHeatRequest,
  EventCategoryDto,
  EventCategoryRulesDto,
  EventDeletionSummaryDto,
  EventDto,
  EnduroStartGridDto,
  BoardSettingsDto,
  SponsorImageDto,
  EventSponsorDto,
  GenerateEnduroGridRequest,
  HeatDto,
  HeatGridDto,
  SaveRulesRequest,
  SponsorInput,
  UpdateEventCategoryRequest,
  UpdateEventRequest,
  UpdateHeatRequest,
  UploadEventLogoRequest,
} from '@mxpro/shared';
import { firstValueFrom } from 'rxjs';
import { downloadFile } from '../../../core/http/download';

export const EVENTS_URL = '/api/events';
export const CHAMPIONSHIPS_URL = '/api/championships';
export const CATEGORIES_URL = '/api/categories';
export const eventCategoriesUrl = (eventId: string) => `${EVENTS_URL}/${eventId}/categories`;
export const heatsUrl = (eventId: string) => `${EVENTS_URL}/${eventId}/heats`;
export const heatGridUrl = (eventId: string, heatId: string) => `${heatsUrl(eventId)}/${heatId}/grid`;
export const enduroStartGridUrl = (eventId: string, eventCategoryId: string, day: string) =>
  `${EVENTS_URL}/${eventId}/enduro/${eventCategoryId}/${day}/grid`;
export const eventLogoUrl = (eventId: string) => `${EVENTS_URL}/${eventId}/logo`;
/** Prévia da logo no painel. `?v=` (logoVersion) muda a URL a cada troca: a API manda cache de um ano. */
export const eventLogoSrc = (eventId: string, logoVersion: string) => `${eventLogoUrl(eventId)}?v=${encodeURIComponent(logoVersion)}`;
export const eventSponsorsUrl = (eventId: string) => `${EVENTS_URL}/${eventId}/sponsors`;
export const eventBoardUrl = (eventId: string) => `${EVENTS_URL}/${eventId}/board`;
export const sponsorImagesUrl = (eventId: string) => `${EVENTS_URL}/${eventId}/sponsor-images`;
/** Prévia da imagem do patrocinador no painel. `?v=` muda a cada imagem nova (a API manda cache longo). */
export const sponsorImageSrc = (eventId: string, imageId: string, version: string) =>
  `${sponsorImagesUrl(eventId)}/${imageId}?v=${encodeURIComponent(version)}`;
export const rulesUrl = (eventId: string, eventCategoryId: string) => `${eventCategoriesUrl(eventId)}/${eventCategoryId}/rules`;

/**
 * Chamadas da API de eventos, campeonatos, categorias e baterias usadas pelas telas do organizador.
 * As LEITURAS das telas usam `httpResource` direto no componente (estado de carregando/erro pronto);
 * este service fica com as ALTERAÇÕES, que acontecem em resposta a um clique.
 */
@Injectable({ providedIn: 'root' })
export class EventsApi {
  private readonly http = inject(HttpClient);

  // ─── Eventos ───
  create(body: CreateEventRequest): Promise<EventDto> {
    return firstValueFrom(this.http.post<EventDto>(EVENTS_URL, body));
  }
  update(id: string, body: UpdateEventRequest): Promise<EventDto> {
    return firstValueFrom(this.http.patch<EventDto>(`${EVENTS_URL}/${id}`, body));
  }
  publish(id: string): Promise<EventDto> {
    return firstValueFrom(this.http.post<EventDto>(`${EVENTS_URL}/${id}/publish`, {}));
  }
  cancel(id: string, reason: string): Promise<EventDto> {
    return firstValueFrom(this.http.post<EventDto>(`${EVENTS_URL}/${id}/cancel`, reason ? { reason } : {}));
  }
  /** Prévia da exclusão: quanta coisa o evento tem (mostrada antes de confirmar). */
  deletionSummary(id: string): Promise<EventDeletionSummaryDto> {
    return firstValueFrom(this.http.get<EventDeletionSummaryDto>(`${EVENTS_URL}/${id}/deletion-summary`));
  }
  /** Exclui o evento com tudo o que ele tem. DELETE com corpo: o Angular exige passar em `body`. */
  remove(id: string, confirmName: string): Promise<void> {
    return firstValueFrom(this.http.delete<void>(`${EVENTS_URL}/${id}`, { body: { confirmName } }));
  }
  createChampionship(body: ChampionshipInput): Promise<ChampionshipDto> {
    return firstValueFrom(this.http.post<ChampionshipDto>(CHAMPIONSHIPS_URL, body));
  }

  /** Envia (ou troca) a logo do evento; devolve a nova versão. */
  uploadLogo(id: string, body: UploadEventLogoRequest): Promise<{ logoVersion: string }> {
    return firstValueFrom(this.http.put<{ logoVersion: string }>(eventLogoUrl(id), body));
  }
  removeLogo(id: string): Promise<void> {
    return firstValueFrom(this.http.delete<void>(eventLogoUrl(id)));
  }

  // ─── Catálogo de categorias ───
  createCategory(body: CategoryInput): Promise<CategoryDto> {
    return firstValueFrom(this.http.post<CategoryDto>(CATEGORIES_URL, body));
  }
  updateCategory(id: string, body: Partial<CategoryInput> & { active?: boolean }): Promise<CategoryDto> {
    return firstValueFrom(this.http.patch<CategoryDto>(`${CATEGORIES_URL}/${id}`, body));
  }
  deleteCategory(id: string): Promise<void> {
    return firstValueFrom(this.http.delete<void>(`${CATEGORIES_URL}/${id}`));
  }

  // ─── Categorias do evento ───
  addEventCategory(eventId: string, body: AddEventCategoryRequest): Promise<EventCategoryDto> {
    return firstValueFrom(this.http.post<EventCategoryDto>(eventCategoriesUrl(eventId), body));
  }
  updateEventCategory(eventId: string, id: string, body: UpdateEventCategoryRequest): Promise<EventCategoryDto> {
    return firstValueFrom(this.http.patch<EventCategoryDto>(`${eventCategoriesUrl(eventId)}/${id}`, body));
  }
  removeEventCategory(eventId: string, id: string): Promise<void> {
    return firstValueFrom(this.http.delete<void>(`${eventCategoriesUrl(eventId)}/${id}`));
  }

  // ─── Regras da prova da categoria ───
  saveRules(eventId: string, eventCategoryId: string, body: SaveRulesRequest): Promise<EventCategoryRulesDto> {
    return firstValueFrom(this.http.put<EventCategoryRulesDto>(rulesUrl(eventId, eventCategoryId), body));
  }

  // ─── Baterias ───
  createHeat(eventId: string, body: CreateHeatRequest): Promise<HeatDto> {
    return firstValueFrom(this.http.post<HeatDto>(heatsUrl(eventId), body));
  }
  updateHeat(eventId: string, id: string, body: UpdateHeatRequest): Promise<HeatDto> {
    return firstValueFrom(this.http.patch<HeatDto>(`${heatsUrl(eventId)}/${id}`, body));
  }
  deleteHeat(eventId: string, id: string): Promise<void> {
    return firstValueFrom(this.http.delete<void>(`${heatsUrl(eventId)}/${id}`));
  }

  // ─── Patrocinadores do telão ───
  /** Substitui a lista inteira; a ordem do array é a ordem de exibição. */
  /** Envia a imagem de um patrocinador (já reduzida no navegador). Entra no telão quando a lista for salva. */
  uploadSponsorImage(eventId: string, body: UploadEventLogoRequest): Promise<SponsorImageDto> {
    return firstValueFrom(this.http.post<SponsorImageDto>(sponsorImagesUrl(eventId), body));
  }

  saveBoardSettings(eventId: string, settings: BoardSettingsDto): Promise<BoardSettingsDto> {
    return firstValueFrom(this.http.put<BoardSettingsDto>(eventBoardUrl(eventId), settings));
  }

  saveSponsors(eventId: string, sponsors: SponsorInput[]): Promise<{ sponsors: EventSponsorDto[] }> {
    return firstValueFrom(this.http.put<{ sponsors: EventSponsorDto[] }>(eventSponsorsUrl(eventId), { sponsors }));
  }

  // ─── Grid de largada ───
  generateGrid(eventId: string, heatId: string): Promise<HeatGridDto> {
    return firstValueFrom(this.http.post<HeatGridDto>(heatGridUrl(eventId, heatId), {}));
  }

  // ─── Grid de largada do Enduro (por categoria e dia) ───
  generateEnduroGrid(eventId: string, eventCategoryId: string, day: string, body: GenerateEnduroGridRequest): Promise<EnduroStartGridDto> {
    return firstValueFrom(this.http.post<EnduroStartGridDto>(enduroStartGridUrl(eventId, eventCategoryId, day), body));
  }
  /** Piloto atrasado: entra na última posição do grid já gerado; devolve o grid atualizado. */
  appendToEnduroGrid(eventId: string, eventCategoryId: string, day: string, body: AppendEnduroGridRequest): Promise<EnduroStartGridDto> {
    return firstValueFrom(this.http.post<EnduroStartGridDto>(`${enduroStartGridUrl(eventId, eventCategoryId, day)}/append`, body));
  }
  /** PDF para imprimir; o nome do arquivo vem do servidor (content-disposition). */
  downloadEnduroGridPdf(eventId: string, eventCategoryId: string, day: string): Promise<void> {
    return downloadFile(this.http, `${enduroStartGridUrl(eventId, eventCategoryId, day)}.pdf`, 'grid-largada.pdf');
  }
}
