import { type TimingEventInput, byTime, effectiveTimingEvents } from './heat-result.js';

/** Largada da bateria derivada dos eventos HEAT_START. */
export interface HeatStartInfo {
  /** Horário da largada que vale (ms desde 1970). */
  startedAt: number;
  startEventId: string;
  /** Largadas lançadas a mais (outro aparelho, toque repetido): sinalizadas, nunca apagadas. */
  extraStartEventIds: string[];
}

/**
 * Largada que vale: a mais cedo entre as não desfeitas (empate de horário: menor id). Duplicatas de
 * id e largadas desfeitas (UNDO) já saem em effectiveTimingEvents. Sem largada → null.
 */
export function heatStart(events: readonly TimingEventInput[]): HeatStartInfo | null {
  const starts = effectiveTimingEvents(events)
    .filter((e) => e.type === 'HEAT_START')
    .sort(byTime);
  const [first, ...extra] = starts;
  if (!first) return null;
  return { startedAt: first.deviceTimestamp, startEventId: first.id, extraStartEventIds: extra.map((e) => e.id) };
}
