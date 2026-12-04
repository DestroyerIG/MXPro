/**
 * Campeonato: regras editáveis e contratos do ranking (fase 7).
 * Os números do ranking vêm do motor (`computeChampionshipStandings`); aqui ficam só os formatos das respostas.
 */
import { CHAMPIONSHIP_TIEBREAKS } from '@mxpro/rules-engine';
import { z } from 'zod';
import type { ChampionshipDto } from './events-defaults.js';
import type { LiveRowStatus } from './live.js';

export { CHAMPIONSHIP_TIEBREAKS, CHAMPIONSHIP_TIEBREAK_LABELS, type ChampionshipTiebreak } from '@mxpro/rules-engine';

export const championshipRulesSchema = z.object({
  discardCount: z
    .number('Informe quantas etapas descartar.')
    .int('Use um número inteiro.')
    .min(0, 'Use de 0 a 20.')
    .max(20, 'Use de 0 a 20.'),
  tiebreak: z.enum(CHAMPIONSHIP_TIEBREAKS, 'Escolha um critério de desempate válido.'),
});
export type ChampionshipRulesInput = z.input<typeof championshipRulesSchema>;

/** Coluna de etapa do ranking. */
export interface StandingsStageDto {
  stageNumber: number;
  eventId: string;
  eventName: string;
  /** A categoria tem resultado oficial vigente nesta etapa. Etapa não realizada aparece, mas sem pontos. */
  held: boolean;
}

export interface StandingsRowDto {
  /** Posição (pode repetir em caso de empate). */
  position: number;
  /** Só nas respostas do painel. */
  pilotId?: string;
  /** Só na resposta do piloto: marca a própria linha. */
  isMe?: boolean;
  /** Número de largada mais recente. */
  raceNumber: string;
  name: string;
  team: string | null;
  total: number;
  /** Células só das etapas realizadas (`held`) da categoria. */
  stages: { stageNumber: number; points: number; discarded: boolean }[];
  wins: number;
  podiums: number;
}

export interface CategoryStandingsDto {
  categoryId: string;
  categoryName: string;
  /** Todas as etapas que contam no campeonato (realizadas ou não), em ordem crescente; `held` diz se a categoria tem dia oficial nela. */
  stages: StandingsStageDto[];
  rows: StandingsRowDto[];
}

export interface ChampionshipStandingsDto {
  championship: ChampionshipDto;
  /** Maior etapa realizada, ou null sem nenhuma. */
  updatedAfterStage: number | null;
  /** Instante do cálculo (ms desde 1970, UTC). */
  computedAt: number;
  categories: CategoryStandingsDto[];
}

export interface NextStageDto {
  eventId: string;
  name: string;
  championshipName: string | null;
  stageNumber: number | null;
  startDate: string;
  venue: string;
  city: string;
  state: string;
  registrationOpen: boolean;
  registrationId: string | null;
}

export interface PilotSummaryDto {
  stagesRaced: number;
  heatWins: number;
  podiums: number;
  bestDayPosition: number | null;
  championships: {
    championshipId: string;
    championshipName: string;
    season: number;
    categoryId: string;
    categoryName: string;
    /** Nulo quando o piloto está inscrito numa etapa que conta, mas ainda não tem pontos no ranking. */
    position: number | null;
    total: number;
  }[];
  nextStage: NextStageDto | null;
}

export interface PilotHistoryItemDto {
  eventId: string;
  eventName: string;
  championshipName: string | null;
  stageNumber: number | null;
  categoryId: string;
  categoryName: string;
  day: string;
  position: number | null;
  totalPoints: number;
  heats: { name: string; status: LiveRowStatus; position: number | null; points: number }[];
  /** `/api/public/live/events/${eventId}/official/${categoryId}/${day}.pdf` */
  officialPdfUrl: string;
}
