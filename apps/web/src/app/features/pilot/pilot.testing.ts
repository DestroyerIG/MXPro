import type { CategoryStandingsDto, PilotHistoryItemDto, PilotSummaryDto } from '@mxpro/shared';

/** Fixtures fictícias da área do piloto (Copa Verão de Motocross), só para os .spec.ts. */
export function summaryDto(patch: Partial<PilotSummaryDto> = {}): PilotSummaryDto {
  return {
    stagesRaced: 3,
    heatWins: 2,
    podiums: 4,
    bestDayPosition: 1,
    championships: [
      { championshipId: 'ch-2026', championshipName: 'Copa Verão', season: 2026, categoryId: 'cat-mx1', categoryName: 'MX1', position: 2, total: 87 },
    ],
    nextStage: {
      eventId: 'ev-3',
      name: 'Copa Verão - Etapa 3',
      championshipName: 'Copa Verão',
      stageNumber: 3,
      startDate: '2027-03-13',
      venue: 'Autódromo Rural',
      city: 'Campinas',
      state: 'SP',
      registrationOpen: true,
      registrationId: null,
    },
    ...patch,
  };
}

export function historyItem(patch: Partial<PilotHistoryItemDto> = {}): PilotHistoryItemDto {
  return {
    eventId: 'ev-1',
    eventName: 'Copa Verão - Etapa 1',
    championshipName: 'Copa Verão',
    stageNumber: 1,
    categoryId: 'cat-mx1',
    categoryName: 'MX1',
    day: '2027-01-16',
    position: 2,
    totalPoints: 47,
    heats: [
      { name: 'B1', status: 'CLASSIFIED', position: 2, points: 22 },
      { name: 'B2', status: 'CLASSIFIED', position: 1, points: 25 },
    ],
    officialPdfUrl: '/api/public/live/events/ev-1/official/cat-mx1/2027-01-16.pdf',
    ...patch,
  };
}

export function categoryStandings(): CategoryStandingsDto {
  return {
    categoryId: 'cat-mx1',
    categoryName: 'MX1',
    stages: [
      { stageNumber: 1, eventId: 'ev-1', eventName: 'Etapa 1', held: true },
      { stageNumber: 2, eventId: 'ev-2', eventName: 'Etapa 2', held: false },
    ],
    rows: [
      { position: 1, raceNumber: '5', name: 'Ana L.', team: null, total: 50, wins: 1, podiums: 1, stages: [{ stageNumber: 1, points: 50, discarded: false }] },
      { position: 2, isMe: true, raceNumber: '27', name: 'Rafael Menezes', team: 'Equipe X', total: 47, wins: 0, podiums: 1, stages: [{ stageNumber: 1, points: 47, discarded: false }] },
    ],
  };
}
