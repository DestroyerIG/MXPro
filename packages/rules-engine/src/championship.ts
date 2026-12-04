/**
 * Classificação de campeonato: soma os pontos oficiais de cada etapa realizada,
 * aplica descarte e desempate. Função pura e determinística, como o resto do motor:
 * a ordem da entrada não muda a saída.
 */

export const CHAMPIONSHIP_TIEBREAKS = ['COUNTBACK', 'LAST_STAGE'] as const;
export type ChampionshipTiebreak = (typeof CHAMPIONSHIP_TIEBREAKS)[number];

export const CHAMPIONSHIP_TIEBREAK_LABELS: Record<ChampionshipTiebreak, string> = {
  COUNTBACK: 'Mais vitórias de bateria, depois mais 2º lugares, 3º…; por fim, a última etapa',
  LAST_STAGE: 'Melhor resultado na última etapa',
};

export interface ChampionshipRules {
  discardCount: number;
  tiebreak: ChampionshipTiebreak;
}

/** Desempenho de um piloto numa etapa: pontos do dia e posição em cada bateria (null = sem posição, ex.: DSQ). */
export interface StagePilotInput {
  pilotId: string;
  points: number;
  heatPositions: (number | null)[];
}

/** Só entram etapas REALIZADAS; quem não aparece numa etapa realizada vale 0 nela. */
export interface StageInput {
  stageNumber: number;
  pilots: StagePilotInput[];
}

export interface ChampionshipStageCell {
  stageNumber: number;
  points: number;
  discarded: boolean;
}

export interface ChampionshipRow {
  position: number;
  pilotId: string;
  total: number;
  /** Uma célula por etapa da entrada, em ordem crescente de stageNumber. */
  stages: ChampionshipStageCell[];
  /** Contados em TODAS as baterias, inclusive as de etapas descartadas. */
  wins: number;
  podiums: number;
}

interface Working {
  pilotId: string;
  total: number;
  stages: ChampionshipStageCell[];
  wins: number;
  podiums: number;
  /** countback[i] = quantas vezes terminou em (i+1)º numa bateria. */
  countback: number[];
}

/** Marca como descartadas as `count` etapas de menor pontuação (empate: sai a de menor stageNumber). */
function applyDiscard(cells: ChampionshipStageCell[], count: number): void {
  [...cells]
    .sort((a, b) => a.points - b.points || a.stageNumber - b.stageNumber)
    .slice(0, count)
    .forEach((cell) => {
      cell.discarded = true;
    });
}

function compareWorking(a: Working, b: Working, tiebreak: ChampionshipTiebreak, maxPosition: number): number {
  if (a.total !== b.total) return b.total - a.total;
  if (tiebreak === 'COUNTBACK') {
    for (let i = 0; i < maxPosition; i++) {
      const diff = (b.countback[i] ?? 0) - (a.countback[i] ?? 0);
      if (diff !== 0) return diff;
    }
  }
  // Última etapa primeiro: etapas já estão em ordem crescente de stageNumber.
  for (let i = a.stages.length - 1; i >= 0; i--) {
    const diff = (b.stages[i]?.points ?? 0) - (a.stages[i]?.points ?? 0);
    if (diff !== 0) return diff;
  }
  return 0;
}

export function computeChampionshipStandings(rules: ChampionshipRules, stages: StageInput[]): ChampionshipRow[] {
  if (stages.length === 0) return [];

  const ordered = [...stages].sort((a, b) => a.stageNumber - b.stageNumber);
  const discardCount = Math.max(0, Math.min(rules.discardCount, ordered.length - 1));

  const pilotIds = new Set<string>();
  for (const stage of ordered) for (const p of stage.pilots) pilotIds.add(p.pilotId);

  let maxPosition = 0;
  const working: Working[] = [];
  for (const pilotId of pilotIds) {
    const cells: ChampionshipStageCell[] = [];
    const countback: number[] = [];
    let wins = 0;
    let podiums = 0;
    for (const stage of ordered) {
      let points = 0;
      for (const entry of stage.pilots) {
        if (entry.pilotId !== pilotId) continue;
        points += entry.points;
        for (const position of entry.heatPositions) {
          if (position === null) continue;
          if (position === 1) wins++;
          if (position >= 1 && position <= 3) podiums++;
          countback[position - 1] = (countback[position - 1] ?? 0) + 1;
          maxPosition = Math.max(maxPosition, position);
        }
      }
      cells.push({ stageNumber: stage.stageNumber, points, discarded: false });
    }
    applyDiscard(cells, discardCount);
    const total = cells.reduce((sum, c) => sum + (c.discarded ? 0 : c.points), 0);
    working.push({ pilotId, total, stages: cells, wins, podiums, countback });
  }

  working.sort(
    (a, b) =>
      compareWorking(a, b, rules.tiebreak, maxPosition) || (a.pilotId < b.pilotId ? -1 : a.pilotId > b.pilotId ? 1 : 0),
  );

  // Empatadas por completo dividem a posição (ranking "1, 1, 3").
  const rows: ChampionshipRow[] = [];
  working.forEach((w, i) => {
    const prev = working[i - 1];
    const tied = prev !== undefined && compareWorking(prev, w, rules.tiebreak, maxPosition) === 0;
    rows.push({
      position: tied ? rows[i - 1]!.position : i + 1,
      pilotId: w.pilotId,
      total: w.total,
      stages: w.stages,
      wins: w.wins,
      podiums: w.podiums,
    });
  });
  return rows;
}
