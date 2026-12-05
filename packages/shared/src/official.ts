/**
 * Contratos do resultado oficial (spec §5.4). Os tipos são importados pelo front com `import type`
 * (o bundle `live` não leva o Zod); os schemas de corpo de requisição só são usados pela API.
 */
import type { EnduroChPenalty, EnduroControl, EnduroControlResult } from '@mxpro/rules-engine';
import { z } from 'zod';
import type { LiveDayDto, LiveGap, LiveHeatDto, LiveRowStatus } from './live.js';
import type { TimingEventDto } from './timing.js';

export type CategoryDayState = 'PENDING' | 'READY' | 'OFFICIAL';

export interface OfficialRow {
  position: number | null;
  registrationId: string;
  raceNumber: string;
  fullName: string;
  team: string | null;
  bike: string;
  laps: number;
  totalTimeMs: number | null;
  bestLapMs: number | null;
  gap: LiveGap | null;
  status: LiveRowStatus;
  penaltyMs: number;
  points: number;
}

export interface OfficialHeat {
  heatId: string;
  name: string;
  startedAt: number;
  flagAt: number | null;
  configVersionId: string;
  rows: OfficialRow[];
}

export interface OfficialDayRow {
  position: number | null;
  registrationId: string;
  raceNumber: string;
  fullName: string;
  team: string | null;
  bike: string;
  totalPoints: number;
  heats: ({ heatId: string; status: LiveRowStatus; position: number | null; points: number } | null)[];
}

export type OfficialCorrectionKind = 'PENALTY' | 'DSQ' | 'UNDO' | 'LINK' | 'DISCARD';

export interface OfficialCorrection {
  heatId: string;
  heatName: string;
  raceNumber: string;
  fullName: string | null;
  kind: OfficialCorrectionKind;
  penaltyMs: number | null;
  reason: string;
  at: number;
}

export interface OfficialSnapshot {
  schemaVersion: 1;
  event: { id: string; name: string; timeZone: string };
  category: { eventCategoryId: string; categoryId: string; name: string };
  day: string;
  heats: OfficialHeat[];
  dayStandings: OfficialDayRow[];
  corrections: OfficialCorrection[];
}

export interface EnduroOfficialRow {
  position: number | null;
  registrationId: string;
  raceNumber: string;
  fullName: string;
  team: string | null;
  bike: string;
  /** Tempo por especial, na ordem de `specials` (nulo = sem tempo). */
  specials: (number | null)[];
  totalMs: number | null;
  gapMs: number | null;
  status: 'FINISHED' | 'INCOMPLETE' | 'OUT_OF_TIME';
  points: number;
  /*
   * Campos do CH: opcionais porque snapshots gravados antes dos CH não os têm (leitura trata ausente como
   * "sem CH": largada null, sem passagens, penalidade 0).
   */
  /** Largada do piloto no grid do dia (ISO); null = sem grid ou fora do grid. */
  startAt?: string | null;
  /** Passagem digitada por CH (minuto do dia), na ordem de `controls` do snapshot; null = sem passagem. */
  passages?: (number | null)[];
  /** Detalhe do motor por CH, na ordem de `controls`; null = sem passagem ou sem largada. */
  controls?: (EnduroControlResult | null)[];
  chPenaltyMs?: number;
}

/** Correção de tempo (substituição ou apagamento) feita no dia, para o PDF/planilha. */
export interface EnduroTimeCorrection {
  raceNumber: string;
  fullName: string;
  specialName: string;
  /**
   * `CONTROL` = passagem de CH: `beforeMs`/`afterMs` são minuto do dia × 60 000 (horário), não duração.
   * Ausente em snapshots antigos = especial.
   */
  kind?: 'SPECIAL' | 'CONTROL';
  beforeMs: number | null;
  afterMs: number | null;
  reason: string;
  at: number;
}

/** Snapshot do Enduro: `dayStandings[i].heats` é `[{ heatId: 'enduro-day', status, position, points }]`. */
export interface EnduroOfficialSnapshot {
  schemaVersion: 1;
  kind: 'ENDURO';
  event: { id: string; name: string; timeZone: string };
  category: { eventCategoryId: string; categoryId: string; name: string };
  day: string;
  specials: { key: string; name: string }[];
  /** CH da config congelada; ausente em snapshots antigos (= sem CH). */
  controls?: EnduroControl[];
  /** Penalidade dos CH da config congelada; ausente em snapshots antigos. */
  chPenalty?: EnduroChPenalty;
  enduroRows: EnduroOfficialRow[];
  dayStandings: OfficialDayRow[];
  corrections: EnduroTimeCorrection[];
}

/** Snapshot de motocross antigo não tem `kind` e continua sendo lido como motocross. */
export type AnyOfficialSnapshot = OfficialSnapshot | EnduroOfficialSnapshot;

export function isEnduroSnapshot(s: AnyOfficialSnapshot): s is EnduroOfficialSnapshot {
  return 'kind' in s && s.kind === 'ENDURO';
}

export interface OfficialRevisionDto {
  id: string;
  revision: number;
  officializedAt: number;
  officializedBy: string;
  reopenedAt: number | null;
  reopenedBy: string | null;
  reopenReason: string | null;
}

export interface CategoryDaySummaryDto {
  eventCategoryId: string;
  categoryId: string;
  categoryName: string;
  /** Enduro não tem bateria: o item abre a grade de tempos em vez da revisão. */
  modality: 'MOTOCROSS' | 'ENDURO';
  day: string;
  state: CategoryDayState;
  heatsFinished: number;
  heatsTotal: number;
  unresolvedCount: number;
  current: OfficialRevisionDto | null;
  lateEventCount: number;
  heatsChanged: boolean;
}

export interface UnresolvedGroupDto {
  heatId: string;
  heatName: string;
  raceNumber: string;
  eventIds: string[];
  firstAt: number;
  lastAt: number;
}

/** Uma pessoa que pode receber correção ou vínculo na bateria (só para o painel; tem nome completo). */
export interface ReviewPersonDto {
  registrationId: string;
  raceNumber: string;
  fullName: string;
  team: string | null;
  /**
   * Categoria do catálogo (o mesmo `categoryId` de `LiveCategoryDto`). Numa bateria mista o mesmo nº pode
   * existir em duas categorias: a linha da tabela acha a inscrição pelo par (categoria, nº), que é único.
   */
  categoryId: string;
}

/** Lançamento efetivo que o organizador pode desfazer na tela "Desfazer…". */
export interface UndoableEventDto {
  heatId: string;
  id: string;
  type: TimingEventDto['type'];
  registrationId: string | null;
  raceNumber: string | null;
  at: number;
  reason: string | null;
}

/** Resposta de `GET /events/:id/results/:eventCategoryId/:day` (a tela de revisão). */
export interface CategoryDayDetailDto {
  summary: CategoryDaySummaryDto;
  heats: (LiveHeatDto & { people: ReviewPersonDto[] })[];
  unresolved: UnresolvedGroupDto[];
  day: LiveDayDto;
  revisions: OfficialRevisionDto[];
  events: UndoableEventDto[];
}

export const reasonSchema = z.string().trim().min(5, 'Informe o motivo.').max(200, 'O motivo deve ter até 200 caracteres.');
export const reopenReasonSchema = z
  .string()
  .trim()
  .min(10, 'Informe o motivo (mínimo de 10 caracteres).')
  .max(500, 'O motivo deve ter até 500 caracteres.');

const raceNumberSchema = z.string().regex(/^\d{1,5}$/, 'Número de largada inválido.');

export const penaltyBodySchema = z.object({
  registrationId: z.uuid('Inscrição inválida.'),
  penaltyMs: z.number().int('Penalidade inválida.').min(1, 'Penalidade inválida.').max(3_600_000, 'Penalidade inválida.'),
  reason: reasonSchema,
});
export const dsqBodySchema = z.object({ registrationId: z.uuid('Inscrição inválida.'), reason: reasonSchema });
export const undoBodySchema = z.object({ eventId: z.uuid('Evento inválido.'), reason: reasonSchema });
export const linkBodySchema = z.object({
  raceNumber: raceNumberSchema,
  registrationId: z.uuid('Inscrição inválida.'),
  reason: reasonSchema,
});
export const discardBodySchema = z.object({ raceNumber: raceNumberSchema, reason: reasonSchema });
