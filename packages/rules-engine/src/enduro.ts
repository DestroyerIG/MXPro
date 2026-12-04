import type { EnduroConfigV1 } from './config.js';

/**
 * Resultado de um dia de Enduro com tempo digitado: soma dos tempos das especiais.
 * Função pura e determinística (mesma config + mesmas entradas = mesma saída), sem I/O.
 * Tempo sempre em ms inteiros.
 */

export interface EnduroEntry {
  registrationId: string;
  raceNumber: string;
  /** Tempo de cada especial em ms, indexado por `specialKey`. Chave fora da config é ignorada. */
  times: Record<string, number>;
}

export interface EnduroDayRow {
  registrationId: string;
  /** null para quem não completou todas as especiais. Empatados dividem a posição (1, 1, 3). */
  position: number | null;
  /** Na ordem de `config.specials`; null = sem tempo naquela especial. */
  specials: (number | null)[];
  totalMs: number | null;
  /** Diferença para o líder; null para o líder e para os incompletos. */
  gapMs: number | null;
  status: 'FINISHED' | 'INCOMPLETE';
  points: number;
}

interface Work {
  entry: EnduroEntry;
  specials: (number | null)[];
  done: number;
  partialMs: number;
  complete: boolean;
}

/** Comparação lexicográfica de dois vetores de tempos (menor vence). */
function compareVectors(a: readonly number[], b: readonly number[]): number {
  for (let i = 0; i < Math.min(a.length, b.length); i++) {
    if (a[i]! !== b[i]!) return a[i]! - b[i]!;
  }
  return 0;
}

/** Número de largada como inteiro, para ordenar; sem dígitos vai para o fim. */
function raceNumberValue(raceNumber: string): number {
  const n = Number.parseInt(raceNumber, 10);
  return Number.isNaN(n) ? Number.MAX_SAFE_INTEGER : n;
}

/** Ordem estável para a saída não depender da ordem da entrada: nº de largada, depois id. */
function byRaceNumber(a: Work, b: Work): number {
  return raceNumberValue(a.entry.raceNumber) - raceNumberValue(b.entry.raceNumber) || a.entry.registrationId.localeCompare(b.entry.registrationId);
}

export function computeEnduroDay(config: EnduroConfigV1, entries: EnduroEntry[]): EnduroDayRow[] {
  const work: Work[] = entries.map((entry) => {
    const specials = config.specials.map((s) => (Object.hasOwn(entry.times, s.key) ? entry.times[s.key]! : null));
    const done = specials.filter((t) => t !== null);
    return {
      entry,
      specials,
      done: done.length,
      partialMs: done.reduce<number>((sum, t) => sum + t!, 0),
      complete: done.length === config.specials.length,
    };
  });

  /** Vetor usado no desempate: BEST_SPECIAL = tempos crescentes; LAST_SPECIAL = da última para a primeira. */
  const tiebreakVector = (w: Work): number[] => {
    const times = w.specials as number[];
    return config.tiebreak === 'BEST_SPECIAL' ? [...times].sort((a, b) => a - b) : [...times].reverse();
  };

  const finished = work.filter((w) => w.complete).sort((a, b) => a.partialMs - b.partialMs || compareVectors(tiebreakVector(a), tiebreakVector(b)) || byRaceNumber(a, b));
  const incomplete = work
    .filter((w) => !w.complete)
    .sort((a, b) => b.done - a.done || a.partialMs - b.partialMs || byRaceNumber(a, b));

  const rows: EnduroDayRow[] = [];
  const leaderMs = finished[0]?.partialMs ?? 0;
  let position = 0;
  finished.forEach((w, i) => {
    const prev = finished[i - 1];
    const tied = prev && prev.partialMs === w.partialMs && compareVectors(tiebreakVector(prev), tiebreakVector(w)) === 0;
    if (!tied) position = i + 1;
    rows.push({
      registrationId: w.entry.registrationId,
      position,
      specials: w.specials,
      totalMs: w.partialMs,
      gapMs: i === 0 ? null : w.partialMs - leaderMs,
      status: 'FINISHED',
      points: config.points[position - 1] ?? 0,
    });
  });
  for (const w of incomplete) {
    rows.push({ registrationId: w.entry.registrationId, position: null, specials: w.specials, totalMs: null, gapMs: null, status: 'INCOMPLETE', points: 0 });
  }
  return rows;
}
