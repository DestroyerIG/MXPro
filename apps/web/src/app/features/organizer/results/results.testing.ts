import type { CategoryDayDetailDto, CategoryDaySummaryDto, LiveRowDto, OfficialRevisionDto } from '@mxpro/shared';
import { eventDto } from '../events/events.testing';

/** Resumos fictícios de categoria por dia para os testes das telas de resultados. */
export function summaryDto(patch: Partial<CategoryDaySummaryDto> = {}): CategoryDaySummaryDto {
  return {
    eventCategoryId: '019a8f00-0000-7000-8000-0000000002a1',
    categoryId: '019a8f00-0000-7000-8000-0000000001a1',
    categoryName: 'MX1',
    modality: 'MOTOCROSS',
    day: '2099-03-13',
    state: 'PENDING',
    heatsFinished: 1,
    heatsTotal: 2,
    unresolvedCount: 0,
    current: null,
    lateEventCount: 0,
    heatsChanged: false,
    ...patch,
  };
}

export function revisionDto(patch: Partial<OfficialRevisionDto> = {}): OfficialRevisionDto {
  return {
    id: '019a8f00-0000-7000-8000-0000000003a1',
    revision: 1,
    officializedAt: Date.UTC(2099, 2, 13, 20, 0, 0),
    officializedBy: 'Marina Duarte',
    reopenedAt: null,
    reopenedBy: null,
    reopenReason: null,
    ...patch,
  };
}

export const REVIEW_EVENT = eventDto({ startDate: '2099-03-13', endDate: '2099-03-13' });
export const HEAT_ID = '019a8f00-0000-7000-8000-0000000004a1';
export const REG_27 = '019a8f00-0000-7000-8000-0000000005a1';
export const REG_14 = '019a8f00-0000-7000-8000-0000000005a2';
/** Inscrito da categoria que não estava no grid (o caso normal do "fora da lista"). */
export const REG_33 = '019a8f00-0000-7000-8000-0000000005a3';
export const PENALTY_EVENT_ID = '019a8f00-0000-7000-8000-0000000006a1';
export const LAP_EVENT_ID = '019a8f00-0000-7000-8000-0000000006a2';
const T0 = Date.UTC(2099, 2, 13, 13, 0, 0);

function row(raceNumber: string, position: number, patch: Partial<LiveRowDto> = {}): LiveRowDto {
  return {
    position,
    raceNumber,
    displayName: `Piloto ${raceNumber}`,
    team: null,
    laps: 3,
    bestLapMs: 60_000,
    lastLapMs: 61_000,
    totalTimeMs: 182_000,
    gap: position === 1 ? { type: 'LEADER' } : { type: 'TIME', ms: 2_800 },
    status: 'CLASSIFIED',
    penaltyMs: 0,
    ...patch,
  };
}

/** Detalhe fictício da categoria no dia (tela de revisão): uma bateria encerrada da MX1. */
export function detailDto(summary: Partial<CategoryDaySummaryDto> = {}, patch: Partial<CategoryDayDetailDto> = {}): CategoryDayDetailDto {
  const s = summaryDto({ state: 'READY', heatsFinished: 1, heatsTotal: 1, unresolvedCount: 1, ...summary });
  return {
    summary: s,
    heats: [
      {
        heat: { id: HEAT_ID, eventId: REVIEW_EVENT.id, name: 'Bateria 1', status: 'FINISHED', scheduledAt: null, startedAt: T0, finished: true, flagAt: T0 + 900_000, day: s.day },
        categories: [
          {
            categoryId: s.categoryId,
            categoryName: s.categoryName,
            leaderLaps: 3,
            totalLaps: null,
            rows: [row('27', 1, { totalTimeMs: 181_500 }), row('14', 2, { totalTimeMs: 194_300, penaltyMs: 10_000, gap: { type: 'TIME', ms: 12_800 } })],
            unavailable: false,
            official: null,
          },
        ],
        updatedAt: T0 + 1_000_000,
        version: 9,
        people: [
          { registrationId: REG_14, raceNumber: '14', fullName: 'Ricardo Martins da Silva', team: 'Equipe Alfa', categoryId: s.categoryId },
          { registrationId: REG_27, raceNumber: '27', fullName: 'Rafael Menezes', team: null, categoryId: s.categoryId },
          { registrationId: REG_33, raceNumber: '33', fullName: 'Bruno Costa', team: null, categoryId: s.categoryId },
        ],
      },
    ],
    unresolved: [{ heatId: HEAT_ID, heatName: 'Bateria 1', raceNumber: '99', eventIds: ['e1', 'e2'], firstAt: T0 + 60_000, lastAt: T0 + 125_000 }],
    day: {
      categoryId: s.categoryId,
      day: s.day,
      heatIds: [HEAT_ID],
      provisional: true,
      official: null,
      rows: [
        { position: 1, raceNumber: '27', displayName: 'Rafael Menezes', team: null, totalPoints: 25, heats: [{ heatId: HEAT_ID, status: 'CLASSIFIED', position: 1, points: 25 }] },
        { position: 2, raceNumber: '14', displayName: 'Ricardo Martins da Silva', team: 'Equipe Alfa', totalPoints: 22, heats: [{ heatId: HEAT_ID, status: 'CLASSIFIED', position: 2, points: 22 }] },
      ],
    },
    revisions: [],
    events: [
      { heatId: HEAT_ID, id: LAP_EVENT_ID, type: 'LAP_PASS', registrationId: REG_14, raceNumber: '14', at: T0 + 65_000, reason: null },
      { heatId: HEAT_ID, id: PENALTY_EVENT_ID, type: 'PENALTY', registrationId: REG_14, raceNumber: '14', at: T0 + 700_000, reason: 'Corte de pista' },
    ],
    ...patch,
  };
}
