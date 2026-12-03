import { HttpClient } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import type { ChampionshipDto, ChampionshipRulesInput, ChampionshipStandingsDto } from '@mxpro/shared';
import { firstValueFrom } from 'rxjs';
import { downloadFile } from '../../../core/http/download';
import { CHAMPIONSHIPS_URL } from '../events/events-api';

export const championshipUrl = (id: string) => `${CHAMPIONSHIPS_URL}/${id}`;
export const standingsUrl = (id: string) => `${championshipUrl(id)}/standings`;
export const standingsFileUrl = (id: string, format: 'pdf' | 'xlsx', categoryId?: string) =>
  `${standingsUrl(id)}.${format}${categoryId ? `?categoryId=${encodeURIComponent(categoryId)}` : ''}`;

/**
 * Chamadas da API do campeonato (fase 7). A tela lê lista e ranking com `httpResource` (leitura que
 * recarrega sozinha); aqui ficam as ações disparadas por clique, como salvar regras e baixar arquivos.
 */
@Injectable({ providedIn: 'root' })
export class ChampionshipApi {
  private readonly http = inject(HttpClient);

  list(): Promise<ChampionshipDto[]> {
    return firstValueFrom(this.http.get<{ championships: ChampionshipDto[] }>(CHAMPIONSHIPS_URL)).then((r) => r.championships);
  }
  get(id: string): Promise<ChampionshipDto> {
    return firstValueFrom(this.http.get<ChampionshipDto>(championshipUrl(id)));
  }
  updateRules(id: string, rules: ChampionshipRulesInput): Promise<ChampionshipDto> {
    return firstValueFrom(this.http.patch<ChampionshipDto>(championshipUrl(id), rules));
  }
  standings(id: string): Promise<ChampionshipStandingsDto> {
    return firstValueFrom(this.http.get<ChampionshipStandingsDto>(standingsUrl(id)));
  }
  /** PDF de uma categoria, ou de todas quando `categoryId` não vem. */
  downloadPdf(id: string, categoryId?: string): Promise<void> {
    return downloadFile(this.http, standingsFileUrl(id, 'pdf', categoryId), 'campeonato.pdf');
  }
  downloadXlsx(id: string): Promise<void> {
    return downloadFile(this.http, standingsFileUrl(id, 'xlsx'), 'campeonato.xlsx');
  }
}
