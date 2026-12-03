import type { ChampionshipDto, ChampionshipStandingsDto } from '@mxpro/shared';

/** Fixtures fictícias do ranking (Copa Verão de Motocross), só para os .spec.ts. */
export function championshipDto(patch: Partial<ChampionshipDto> = {}): ChampionshipDto {
  return { id: 'ch-2027', name: 'Copa Verão de Motocross', season: 2027, eventCount: 3, discardCount: 1, tiebreak: 'COUNTBACK', ...patch };
}

export const CHAMPIONSHIP_LIST = [championshipDto({ id: 'ch-2026', season: 2026 }), championshipDto()];

const STAGES = [
  { stageNumber: 1, eventId: 'ev-1', eventName: 'Etapa 1', held: true },
  { stageNumber: 2, eventId: 'ev-2', eventName: 'Etapa 2', held: true },
  { stageNumber: 3, eventId: 'ev-3', eventName: 'Etapa 3', held: false },
];

export function standingsDto(patch: Partial<ChampionshipStandingsDto> = {}): ChampionshipStandingsDto {
  return {
    championship: championshipDto(),
    updatedAfterStage: 2,
    // 03/12/2026 17:30 UTC = 14:30 em São Paulo
    computedAt: Date.UTC(2026, 11, 3, 17, 30),
    categories: [
      {
        categoryId: 'cat-mx1',
        categoryName: 'MX1',
        stages: STAGES,
        rows: [
          {
            position: 1, pilotId: 'p1', raceNumber: '27', name: 'João Silva', team: 'Equipe X', total: 47, wins: 1, podiums: 2,
            stages: [{ stageNumber: 1, points: 22, discarded: true }, { stageNumber: 2, points: 47, discarded: false }],
          },
          {
            position: 2, pilotId: 'p2', raceNumber: '14', name: 'Pedro Souza', team: null, total: 44, wins: 0, podiums: 1,
            stages: [{ stageNumber: 1, points: 44, discarded: false }, { stageNumber: 2, points: 0, discarded: true }],
          },
        ],
      },
      {
        categoryId: 'cat-mx2',
        categoryName: 'MX2',
        stages: STAGES,
        rows: [
          {
            position: 1, pilotId: 'p3', raceNumber: '5', name: 'Ana Lima', team: null, total: 50, wins: 1, podiums: 1,
            stages: [{ stageNumber: 1, points: 50, discarded: false }, { stageNumber: 2, points: 0, discarded: true }],
          },
        ],
      },
    ],
    ...patch,
  };
}
