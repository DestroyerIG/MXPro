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
  /**
   * Minuto do dia (0–1439, fuso do evento) da largada do piloto no grid; null = sem grid/fora do grid.
   * Opcional (padrão null) para quem ainda não usa CH.
   */
  startMinute?: number | null;
  /**
   * Horário de passagem em cada CH como minuto do dia (0–1439), indexado por `controlKey`.
   * Chave fora da config é ignorada. Passagem após a meia-noite não é tratada (prova no mesmo dia).
   */
  controls?: Record<string, number>;
}

/** Detalhe de um CH para um piloto. */
export interface EnduroControlResult {
  /** Minuto do dia da passagem digitada. */
  passage: number;
  /** Minutos inteiros: positivo = atraso, negativo = adiantamento (antes da tolerância). */
  deviation: number;
  penaltyMs: number;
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
  /** OUT_OF_TIME: estourou o atraso máximo em algum CH (sem posição nem pontos). */
  status: 'FINISHED' | 'INCOMPLETE' | 'OUT_OF_TIME';
  points: number;
  /** Na ordem de `config.controls`; null = sem passagem ou sem largada. */
  controls: (EnduroControlResult | null)[];
  /** Soma das penalidades dos CH (0 sem CH). */
  chPenaltyMs: number;
}

interface Work {
  entry: EnduroEntry;
  specials: (number | null)[];
  done: number;
  /** Soma das especiais + penalidade dos CH. */
  partialMs: number;
  specialsMs: number;
  complete: boolean;
  controls: (EnduroControlResult | null)[];
  chPenaltyMs: number;
  outOfTime: boolean;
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
    const startMinute = entry.startMinute ?? null;
    const passages = entry.controls ?? {};
    const { latePerMinuteMs, earlyPerMinuteMs, toleranceMinutes, maxLateMinutes } = config.chPenalty;
    let outOfTime = false;
    const controls = config.controls.map((c): EnduroControlResult | null => {
      if (startMinute === null || !Object.hasOwn(passages, c.key)) return null;
      const passage = passages[c.key]!;
      const deviation = passage - (startMinute + c.idealOffsetMinutes);
      const late = Math.max(0, deviation - toleranceMinutes);
      const early = Math.max(0, -deviation - toleranceMinutes);
      if (maxLateMinutes !== null && deviation > maxLateMinutes) outOfTime = true;
      return { passage, deviation, penaltyMs: late * latePerMinuteMs + early * earlyPerMinuteMs };
    });
    const chPenaltyMs = controls.reduce((sum, c) => sum + (c?.penaltyMs ?? 0), 0);
    const specialsDone = done.length === config.specials.length;
    // Sem CH na config nada muda: vale só ter todas as especiais.
    const controlsDone = config.controls.length === 0 || (startMinute !== null && controls.every((c) => c !== null));
    return {
      entry,
      specials,
      done: done.length,
      partialMs: done.reduce<number>((sum, t) => sum + t!, 0) + chPenaltyMs,
      // O desempate compara só as especiais, então guardamos o tempo delas à parte.
      specialsMs: done.reduce<number>((sum, t) => sum + t!, 0),
      complete: specialsDone && controlsDone && !outOfTime,
      controls,
      chPenaltyMs,
      outOfTime,
    };
  });

  /** Vetor usado no desempate: BEST_SPECIAL = tempos crescentes; LAST_SPECIAL = da última para a primeira. */
  const tiebreakVector = (w: Work): number[] => {
    const times = w.specials as number[];
    return config.tiebreak === 'BEST_SPECIAL' ? [...times].sort((a, b) => a - b) : [...times].reverse();
  };

  const finished = work.filter((w) => w.complete).sort((a, b) => a.partialMs - b.partialMs || compareVectors(tiebreakVector(a), tiebreakVector(b)) || byRaceNumber(a, b));
  const unranked = (list: Work[]) => list.sort((a, b) => b.done - a.done || a.specialsMs - b.specialsMs || byRaceNumber(a, b));
  const incomplete = unranked(work.filter((w) => !w.complete && !w.outOfTime));
  const outOfTime = unranked(work.filter((w) => !w.complete && w.outOfTime));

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
      controls: w.controls,
      chPenaltyMs: w.chPenaltyMs,
    });
  });
  const unrankedRow = (w: Work, status: 'INCOMPLETE' | 'OUT_OF_TIME'): EnduroDayRow => ({
    registrationId: w.entry.registrationId,
    position: null,
    specials: w.specials,
    totalMs: null,
    gapMs: null,
    status,
    points: 0,
    controls: w.controls,
    chPenaltyMs: w.chPenaltyMs,
  });
  for (const w of incomplete) rows.push(unrankedRow(w, 'INCOMPLETE'));
  for (const w of outOfTime) rows.push(unrankedRow(w, 'OUT_OF_TIME'));
  return rows;
}
