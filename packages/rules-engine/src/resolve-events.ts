import { type TimingEventInput, byTime } from './heat-result.js';

/**
 * Aplica os vínculos (`LINK`) aos eventos: um LINK é um evento compensatório que atribui passagens
 * "fora da lista" (sem inscrição) a uma inscrição, sem editar o evento original (append-only).
 *
 * Função PURA. Devolve os eventos SEM os LINK; cada evento citado por um LINK efetivo ganha o
 * `registrationId` do LINK. Os UNDO continuam na saída, porque `computeHeatResult` os aplica.
 * - LINK desfeito (UNDO com `undoneEventId` = id do LINK) não vale;
 * - dois LINK efetivos para o mesmo evento: vale o último (`deviceTimestamp`, depois `id`);
 * - id citado que não existe nos eventos é ignorado.
 */
export function resolveTimingEvents(events: readonly TimingEventInput[]): TimingEventInput[] {
  const unique = new Map<string, TimingEventInput>();
  for (const e of events) if (!unique.has(e.id)) unique.set(e.id, e);
  const all = [...unique.values()];

  const undone = new Set(all.filter((e) => e.type === 'UNDO' && e.payload?.undoneEventId).map((e) => e.payload!.undoneEventId!));
  const links = all.filter((e) => e.type === 'LINK' && e.registrationId !== null && !undone.has(e.id)).sort(byTime);

  // Em ordem crescente, o último a escrever vence.
  const owner = new Map<string, string>();
  for (const l of links) {
    for (const target of l.payload?.linkedEventIds ?? []) if (unique.has(target)) owner.set(target, l.registrationId!);
  }

  return all
    .filter((e) => e.type !== 'LINK')
    .map((e) => (owner.has(e.id) ? { ...e, registrationId: owner.get(e.id)! } : e));
}
