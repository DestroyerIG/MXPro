import { effectiveTimingEvents } from '@mxpro/rules-engine';
import type { TimingEventDto } from '@mxpro/shared';
import { type HeatEntry, type TimingEvent, entryKeyOf } from './timing.model';

/**
 * Derivações do log de eventos de cronometragem (funções puras, sem Angular).
 *
 * Isto é a VISÃO DE PISTA (o que o cronometrista precisa ver agora). A classificação oficial,
 * com volta mínima, desempate e pontos, será do motor de regras (`packages/rules-engine`).
 */

export interface PilotSummary {
  entry: HeatEntry;
  laps: number;
  lastLapMs: number | null;
  bestLapMs: number | null;
  penaltyMs: number;
  disqualified: boolean;
}

export interface PassView {
  eventId: string;
  raceNumber: string;
  lap: number;
  lapMs: number;
}

/**
 * Eventos que valem (sem UNDO, sem desfeitos, sem duplicata de id), em ordem de horário do toque.
 * A regra é a do motor de regras: a tela de pista e o resultado oficial nunca divergem.
 */
const effective = (events: readonly TimingEventDto[]) => effectiveTimingEvents(events);

/** Passagens válidas por piloto, cada uma com nº da volta e tempo da volta. */
function lapsByPilot(events: readonly TimingEventDto[], heatStartedAt: number): Map<string, PassView[]> {
  const result = new Map<string, PassView[]>();
  const lastPassAt = new Map<string, number>(); // horário da passagem anterior de cada piloto
  for (const e of effective(events)) {
    if (e.type !== 'LAP_PASS') continue;
    const key = entryKeyOf({ registrationId: e.registrationId, payload: e.payload ?? {} });
    const list = result.get(key) ?? [];
    const previousAt = lastPassAt.get(key) ?? heatStartedAt; // 1ª volta conta da largada
    list.push({ eventId: e.id, raceNumber: e.payload?.raceNumber ?? '', lap: list.length + 1, lapMs: e.deviceTimestamp - previousAt });
    result.set(key, list);
    lastPassAt.set(key, e.deviceTimestamp);
  }
  return result;
}

export function summarizePilots(
  entries: readonly HeatEntry[],
  events: readonly TimingEventDto[],
  heatStartedAt: number,
): PilotSummary[] {
  const valid = effective(events);
  const laps = lapsByPilot(events, heatStartedAt);
  return entries.map((entry) => {
    const own = valid.filter((e) => entryKeyOf({ registrationId: e.registrationId, payload: e.payload ?? {} }) === entry.key);
    const passes = laps.get(entry.key) ?? [];
    return {
      entry,
      laps: passes.length,
      lastLapMs: passes.at(-1)?.lapMs ?? null,
      bestLapMs: passes.length ? Math.min(...passes.map((p) => p.lapMs)) : null,
      penaltyMs: own.filter((e) => e.type === 'PENALTY').reduce((sum, e) => sum + (e.payload?.penaltyMs ?? 0), 0),
      disqualified: own.some((e) => e.type === 'DSQ'),
    };
  });
}

/** Últimas passagens de todos os pilotos, mais recente primeiro. */
export function recentPasses(
  entries: readonly HeatEntry[],
  events: readonly TimingEventDto[],
  heatStartedAt: number,
  limit: number,
): PassView[] {
  const numberOf = new Map(entries.map((e) => [e.key, e.raceNumber]));
  const at = new Map(events.map((e) => [e.id, e.deviceTimestamp]));
  return [...lapsByPilot(events, heatStartedAt)]
    // Nº do cartão; sem cartão (pacote não conhece a inscrição), o nº gravado no próprio evento.
    .flatMap(([key, passes]) => passes.map((p) => ({ ...p, raceNumber: numberOf.get(key) ?? (p.raceNumber || '?') })))
    .sort((a, b) => (at.get(b.eventId) ?? 0) - (at.get(a.eventId) ?? 0))
    .slice(0, limit);
}

/**
 * Última ação LANÇADA NESTE APARELHO que ainda vale (alvo do "Desfazer última"). Eventos de outro
 * cronometrista não entram: cada um desfaz o que ele mesmo tocou. A largada só pode ser desfeita
 * enquanto não houver passagem válida (depois dela, os tempos já dependem do horário da largada).
 */
export function lastUndoable(events: readonly TimingEvent[], beingUndone: ReadonlySet<string> = new Set()): TimingEvent | undefined {
  // `beingUndone`: alvos cujo UNDO ainda está sendo gravado; contam como já desfeitos (toque duplo).
  const undone = new Set([...events.filter((e) => e.type === 'UNDO').map((e) => e.payload.undoneEventId), ...beingUndone]);
  const hasLap = effective(events.filter((e) => !beingUndone.has(e.id))).some((e) => e.type === 'LAP_PASS');
  const ordered = [...events].sort((a, b) => a.deviceTimestamp - b.deviceTimestamp || (a.id < b.id ? -1 : 1));
  for (let i = ordered.length - 1; i >= 0; i--) {
    const e = ordered[i];
    if (e.origin !== 'LOCAL' || e.type === 'UNDO' || undone.has(e.id)) continue;
    if (e.type === 'HEAT_START' && hasLap) continue;
    return e;
  }
  return undefined;
}

export function isFinished(events: readonly TimingEventDto[]): boolean {
  return effective(events).some((e) => e.type === 'FINISH_FLAG');
}

/**
 * Janela de duplicata quando a categoria não tem volta mínima (`minLapMs` 0 ou ausente): duas
 * passagens do mesmo piloto em aparelhos diferentes a menos de 10 s são, na prática, o mesmo toque.
 */
export const DEFAULT_DUPLICATE_WINDOW_MS = 10_000;

/**
 * Duplicata provável entre aparelhos: o mesmo piloto passou duas vezes, lançado por aparelhos
 * DIFERENTES, com intervalo menor que a volta mínima da categoria (dois cronometristas tocaram a
 * mesma passagem). Devolve o id da passagem MAIS NOVA de cada par, que é a candidata a "Desfazer".
 * Nada é apagado: a tela só sinaliza. Do mesmo aparelho não entra aqui (o aviso de volta mínima já cobre).
 * `minLapMsOf` recebe a chave do cartão (a inscrição, ou `#nº` no fora da lista); sem volta mínima
 * (0 ou ausente), usa `DEFAULT_DUPLICATE_WINDOW_MS`.
 */
export function probableDuplicates(
  entries: readonly HeatEntry[],
  events: readonly TimingEvent[],
  minLapMsOf: (key: string) => number | undefined,
): Set<string> {
  const known = new Set(entries.map((e) => e.key));
  const deviceOf = new Map(events.map((e) => [e.id, e.deviceId]));
  const previous = new Map<string, { id: string; deviceTimestamp: number }>(); // passagem anterior de cada piloto
  const flagged = new Set<string>();
  for (const e of effective(events)) {
    if (e.type !== 'LAP_PASS') continue;
    const key = entryKeyOf({ registrationId: e.registrationId, payload: e.payload ?? {} });
    if (!known.has(key)) continue;
    const before = previous.get(key);
    if (
      before &&
      deviceOf.get(before.id) !== deviceOf.get(e.id) &&
      e.deviceTimestamp - before.deviceTimestamp < (minLapMsOf(key) || DEFAULT_DUPLICATE_WINDOW_MS)
    ) {
      flagged.add(e.id);
    }
    previous.set(key, e);
  }
  return flagged;
}
