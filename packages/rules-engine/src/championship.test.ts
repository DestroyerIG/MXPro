import { describe, expect, it } from 'vitest';
import { type ChampionshipRules, type StageInput, computeChampionshipStandings } from './championship.js';

const COUNTBACK: ChampionshipRules = { discardCount: 0, tiebreak: 'COUNTBACK' };

/** Piloto numa etapa: p('A', 25, [1, 1]) */
function p(pilotId: string, points: number, heatPositions: (number | null)[] = []) {
  return { pilotId, points, heatPositions };
}

describe('computeChampionshipStandings', () => {
  it('soma os pontos das etapas', () => {
    const stages: StageInput[] = [
      { stageNumber: 1, pilots: [p('A', 47, [1]), p('B', 44, [2])] },
      { stageNumber: 2, pilots: [p('A', 50, [1]), p('B', 47, [2])] },
    ];
    const rows = computeChampionshipStandings(COUNTBACK, stages);
    expect(rows.map((r) => [r.pilotId, r.total, r.position])).toEqual([
      ['A', 97, 1],
      ['B', 91, 2],
    ]);
  });

  it('etapa faltada vale 0 e é descartada', () => {
    const stages: StageInput[] = [
      { stageNumber: 1, pilots: [p('A', 25), p('B', 22)] },
      { stageNumber: 2, pilots: [p('B', 22)] },
      { stageNumber: 3, pilots: [p('A', 25), p('B', 22)] },
    ];
    const a = computeChampionshipStandings({ discardCount: 1, tiebreak: 'COUNTBACK' }, stages).find(
      (r) => r.pilotId === 'A',
    )!;
    expect(a.stages[1]).toEqual({ stageNumber: 2, points: 0, discarded: true });
    expect(a.total).toBe(50);
  });

  it('descarte limitado a etapas realizadas menos uma', () => {
    const stages: StageInput[] = [
      { stageNumber: 1, pilots: [p('A', 10)] },
      { stageNumber: 2, pilots: [p('A', 20)] },
    ];
    const [a] = computeChampionshipStandings({ discardCount: 5, tiebreak: 'COUNTBACK' }, stages);
    expect(a!.stages.filter((s) => s.discarded)).toHaveLength(1);
    expect(a!.total).toBe(20);
  });

  it('empate entre candidatas ao descarte descarta a de menor stageNumber', () => {
    const stages: StageInput[] = [
      { stageNumber: 1, pilots: [p('A', 20)] },
      { stageNumber: 2, pilots: [p('A', 20)] },
      { stageNumber: 3, pilots: [p('A', 30)] },
    ];
    const [a] = computeChampionshipStandings({ discardCount: 1, tiebreak: 'COUNTBACK' }, stages);
    expect(a!.stages.map((s) => s.discarded)).toEqual([true, false, false]);
  });

  it('desempate por vitórias', () => {
    const stages: StageInput[] = [
      { stageNumber: 1, pilots: [p('A', 50, [1, 1]), p('B', 50, [1, 2])] },
    ];
    const rows = computeChampionshipStandings(COUNTBACK, stages);
    expect(rows.map((r) => r.pilotId)).toEqual(['A', 'B']);
    expect(rows.map((r) => r.position)).toEqual([1, 2]);
  });

  it('desempate por 2º lugares quando as vitórias são iguais', () => {
    const stages: StageInput[] = [
      { stageNumber: 1, pilots: [p('B', 40, [1, 3]), p('A', 40, [1, 2])] },
    ];
    const rows = computeChampionshipStandings(COUNTBACK, stages);
    expect(rows.map((r) => r.pilotId)).toEqual(['A', 'B']);
  });

  it('desempate pela última etapa quando a contagem é igual', () => {
    const stages: StageInput[] = [
      { stageNumber: 1, pilots: [p('A', 20, [2]), p('B', 30, [2])] },
      { stageNumber: 2, pilots: [p('A', 30, [2]), p('B', 20, [2])] },
    ];
    const rows = computeChampionshipStandings(COUNTBACK, stages);
    expect(rows.map((r) => r.pilotId)).toEqual(['A', 'B']);
    expect(rows.map((r) => r.position)).toEqual([1, 2]);
  });

  it('LAST_STAGE ignora vitórias', () => {
    const stages: StageInput[] = [
      { stageNumber: 1, pilots: [p('A', 20, [2]), p('B', 30, [1, 1, 1])] },
      { stageNumber: 2, pilots: [p('A', 30, [2]), p('B', 20, [2])] },
    ];
    const rows = computeChampionshipStandings({ discardCount: 0, tiebreak: 'LAST_STAGE' }, stages);
    expect(rows.map((r) => r.pilotId)).toEqual(['A', 'B']);
    expect(rows[1]!.wins).toBe(3);
  });

  it('empate persistente divide a posição', () => {
    const stages: StageInput[] = [
      { stageNumber: 1, pilots: [p('B', 30, [1]), p('A', 30, [1]), p('C', 10, [2])] },
    ];
    const rows = computeChampionshipStandings(COUNTBACK, stages);
    expect(rows.map((r) => [r.pilotId, r.position])).toEqual([
      ['A', 1],
      ['B', 1],
      ['C', 3],
    ]);
  });

  it('piloto só com DSQ ainda aparece com total 0', () => {
    const rows = computeChampionshipStandings(COUNTBACK, [{ stageNumber: 1, pilots: [p('A', 0, [null])] }]);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ pilotId: 'A', total: 0, wins: 0, podiums: 0 });
  });

  it('conta vitórias e pódios também nas etapas descartadas', () => {
    const stages: StageInput[] = [
      { stageNumber: 1, pilots: [p('A', 5, [1, 3])] },
      { stageNumber: 2, pilots: [p('A', 50, [1, 4])] },
    ];
    const [a] = computeChampionshipStandings({ discardCount: 1, tiebreak: 'COUNTBACK' }, stages);
    expect(a!.stages[0]!.discarded).toBe(true);
    expect([a!.wins, a!.podiums]).toEqual([2, 3]);
  });

  it('sem etapas devolve lista vazia', () => {
    expect(computeChampionshipStandings(COUNTBACK, [])).toEqual([]);
  });

  it('é determinístico: a ordem das etapas e dos pilotos não muda a saída', () => {
    const stages: StageInput[] = [
      { stageNumber: 1, pilots: [p('A', 25, [1]), p('B', 22, [2]), p('C', 22, [2])] },
      { stageNumber: 2, pilots: [p('C', 25, [1]), p('A', 22, [2])] },
      { stageNumber: 3, pilots: [p('B', 25, [1]), p('C', 20, [3]), p('A', 18, [4])] },
    ];
    const rules: ChampionshipRules = { discardCount: 1, tiebreak: 'COUNTBACK' };
    const shuffled: StageInput[] = [
      { stageNumber: 3, pilots: [p('A', 18, [4]), p('C', 20, [3]), p('B', 25, [1])] },
      { stageNumber: 1, pilots: [p('C', 22, [2]), p('A', 25, [1]), p('B', 22, [2])] },
      { stageNumber: 2, pilots: [p('A', 22, [2]), p('C', 25, [1])] },
    ];
    expect(computeChampionshipStandings(rules, shuffled)).toEqual(computeChampionshipStandings(rules, stages));
  });
});
