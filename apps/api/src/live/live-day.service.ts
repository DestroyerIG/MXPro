import type { PrismaClient } from '@mxpro/db';
import { computeDayStandings } from '@mxpro/rules-engine';
import { type LiveDayDto, type LiveDayRowDto, eventDayKey } from '@mxpro/shared';
import { PUBLIC_EVENT_STATUSES } from './live-event.service.ts';
import { type LiveLogger, type ResolvedHeat, resolveHeat } from './live-heat.service.ts';

/**
 * Geral do dia de uma categoria (spec §5.1): soma as baterias do dia já largadas e não canceladas, na ordem
 * da largada, cada uma com a config dela (reaproveita `resolveHeat`, a mesma resolução do ao vivo da bateria).
 * `categoryId` é o do catálogo. Devolve null se o evento não é público ou a categoria não está nele.
 */
export async function computeLiveDay(
  db: PrismaClient,
  eventId: string,
  categoryId: string,
  day: string,
  _now: Date,
  log?: LiveLogger,
): Promise<LiveDayDto | null> {
  const event = await db.event.findFirst({
    where: { id: eventId, status: { in: [...PUBLIC_EVENT_STATUSES] } },
    select: {
      timeZone: true,
      categories: { where: { categoryId }, select: { id: true } },
      heats: { where: { status: { not: 'CANCELED' }, categories: { some: { eventCategory: { categoryId } } } }, select: { id: true } },
    },
  });
  const eventCategory = event?.categories[0];
  if (!event || !eventCategory) return null;

  const resolved = (await Promise.all(event.heats.map((h) => resolveHeat(db, h.id, log)))).flatMap((r) => (r ? [r] : []));
  const inDay = resolved.filter((r) => heatDayKey(r) === day);
  return liveDayFromResolved(inDay, categoryId, eventCategory.id, day);
}

/** Dia local da bateria: o da largada efetiva ou, sem ela, o do horário previsto (null sem nenhum dos dois). */
export function heatDayKey(r: ResolvedHeat): string | null {
  const base = r.startedAt ?? r.heat.scheduledAt?.getTime() ?? null;
  return base === null ? null : eventDayKey(base, r.heat.timeZone);
}

/**
 * Geral do dia a partir das baterias já resolvidas daquele dia (sem as canceladas). Separado de
 * `computeLiveDay` para o painel do organizador (fase 6b) usar o mesmo cálculo com evento em rascunho.
 */
export function liveDayFromResolved(inDay: ResolvedHeat[], categoryId: string, eventCategoryId: string, day: string): LiveDayDto {
  // Provisório enquanto alguma bateria da categoria no dia (inclusive a não largada) não tiver bandeirada.
  const provisional = inDay.some((r) => r.status !== 'FINISHED');

  const played = inDay
    .filter((r) => r.startedAt !== null)
    .sort((a, b) => a.startedAt! - b.startedAt! || a.heat.name.localeCompare(b.heat.name, 'pt-BR'))
    .flatMap((r) => {
      const cat = r.categories.find((c) => c.categoryId === categoryId);
      return cat?.result && cat.config ? [{ heatId: r.heat.id, result: cat.result, config: cat.config, people: r.people }] : [];
    });

  const standings = computeDayStandings({ categoryId: eventCategoryId, heats: played.map(({ heatId, result, config }) => ({ heatId, result, config })) });
  const people = new Map(played.flatMap((p) => [...p.people]));
  const rows: LiveDayRowDto[] = standings.rows.flatMap((row) => {
    const who = people.get(row.registrationId);
    if (!who) return [];
    return [
      {
        position: row.position,
        raceNumber: who.raceNumber,
        displayName: who.displayName,
        team: who.team,
        totalPoints: row.totalPoints,
        heats: row.heats.map((h) => (h ? { heatId: h.heatId, status: h.status, position: h.position, points: h.points } : null)),
      },
    ];
  });

  return { categoryId, day, heatIds: played.map((p) => p.heatId), provisional, official: null, rows };
}
