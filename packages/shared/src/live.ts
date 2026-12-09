/**
 * Contratos do resultado ao vivo (API -> bundle `live` do front). Só tipos e funções puras:
 * nada de Zod aqui, para o front importar sem levar a biblioteca de validação.
 */
import type { PublicNameDisplay } from './branding-defaults.js';

export type LiveGap = { type: 'LEADER' } | { type: 'TIME'; ms: number } | { type: 'LAPS'; laps: number };

export type LiveRowStatus = 'CLASSIFIED' | 'NOT_CLASSIFIED' | 'DNS' | 'DSQ';
export type LiveHeatStatus = 'SCHEDULED' | 'IN_PROGRESS' | 'FINISHED';

export interface LiveRowDto {
  position: number | null;
  raceNumber: string;
  displayName: string;
  team: string | null;
  laps: number;
  bestLapMs: number | null;
  lastLapMs: number | null;
  /** Tempo total do motor (com penalidade); nulo sem volta. A revisão do painel mostra na coluna TOTAL. */
  totalTimeMs: number | null;
  gap: LiveGap | null;
  status: LiveRowStatus;
  penaltyMs: number;
  /**
   * Inscrição da linha. Só na revisão do painel (o ao vivo público não leva): o nº pode repetir na mesma
   * categoria, então a linha acha o piloto por aqui, não pelo nº.
   */
  registrationId?: string;
}

export interface LiveCategoryDto {
  categoryId: string;
  categoryName: string;
  leaderLaps: number;
  totalLaps: number | null;
  rows: LiveRowDto[];
  /** true quando a config da categoria é inválida. */
  unavailable: boolean;
  /** Revisão oficial vigente desta categoria no dia da bateria: as linhas são as congeladas; nulo = ao vivo. */
  official: { revision: number } | null;
}

export interface LiveHeatDto {
  heat: {
    id: string;
    eventId: string;
    name: string;
    status: LiveHeatStatus;
    scheduledAt: number | null;
    startedAt: number | null;
    finished: boolean;
    flagAt: number | null;
    day: string | null;
  };
  categories: LiveCategoryDto[];
  updatedAt: number;
  version: number;
}

export interface LiveHeatSummaryDto {
  id: string;
  name: string;
  status: LiveHeatStatus;
  scheduledAt: number | null;
  startedAt: number | null;
  day: string | null;
  categoryIds: string[];
  /** Sobe a cada recálculo da bateria (o front ignora versão menor ou igual). */
  version: number;
}

export interface LiveSponsorDto {
  name: string;
  logoUrl: string;
}

export interface LiveEventDto {
  id: string;
  name: string;
  venue: string;
  city: string;
  state: string;
  timeZone: string;
  startDate: string;
  endDate: string;
  /** `id` é o `categoryId` do catálogo. */
  categories: { id: string; name: string; modality: 'MOTOCROSS' | 'ENDURO' }[];
  heats: LiveHeatSummaryDto[];
  /** Datas AAAA-MM-DD em ordem crescente. */
  days: string[];
  onAirHeatId: string | null;
  sponsors: LiveSponsorDto[];
  /** Entre baterias, o telão alterna a última bateria encerrada e o Enduro (escolha do organizador). */
  boardAlternatesEnduro: boolean;
  /** Categorias/dias com resultado oficial vigente (`categoryId` do catálogo). */
  officials: { categoryId: string; day: string; revision: number }[];
}

export interface LiveDayRowDto {
  position: number | null;
  raceNumber: string;
  displayName: string;
  team: string | null;
  totalPoints: number;
  heats: ({ heatId: string; status: LiveRowDto['status']; position: number | null; points: number } | null)[];
  /** Só no Enduro: tempos do dia (ms inteiros) na ordem de `LiveDayDto.specials`. */
  enduro?: LiveEnduroCellsDto;
}

/** Linha do Enduro no ao vivo: especiais, penalidade dos CH, total e diferença para o líder. */
export interface LiveEnduroCellsDto {
  /** Tempo por especial, na ordem de `LiveDayDto.specials` (nulo = sem tempo). */
  specials: (number | null)[];
  chPenaltyMs: number;
  totalMs: number | null;
  gapMs: number | null;
  status: 'FINISHED' | 'INCOMPLETE' | 'OUT_OF_TIME';
}

export interface LiveDayDto {
  categoryId: string;
  day: string;
  heatIds: string[];
  provisional: boolean;
  /** Revisão oficial vigente desta categoria no dia; nulo = provisório. */
  official: { revision: number; officializedAt: number } | null;
  /** Só no Enduro: nomes das especiais (ES1, ES2…), na ordem de `rows[i].enduro.specials`. */
  specials?: string[];
  rows: LiveDayRowDto[];
}

const NAME_PARTICLES = new Set(['da', 'de', 'do', 'das', 'dos', 'e']);

/** Nome que o público vê: completo ou iniciais (sem partículas), conforme a configuração. */
export function publicDisplayName(fullName: string, mode: PublicNameDisplay): string {
  const words = fullName.trim().split(/\s+/).filter(Boolean);
  if (mode === 'FULL_NAME') return words.join(' ');
  const significant = words.filter((w) => !NAME_PARTICLES.has(w.toLowerCase()));
  const used = significant.length > 0 ? significant : words;
  return used.map((w) => `${w.charAt(0).toUpperCase()}.`).join(' ');
}

/** Data local `AAAA-MM-DD` de um instante no fuso do evento. */
export function eventDayKey(instantMs: number, timeZone: string): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(new Date(instantMs));
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? '';
  return `${get('year')}-${get('month')}-${get('day')}`;
}
