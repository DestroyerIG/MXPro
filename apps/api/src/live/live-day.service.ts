import { SETTINGS_ID } from '@mxpro/db';
import type { PrismaClient } from '@mxpro/db';
import { type DayStandings, type HeatResult, type MotocrossConfigV1, computeDayStandings } from '@mxpro/rules-engine';
import { type LiveDayDto, type LiveDayRowDto, type AnyOfficialSnapshot, type PublicNameDisplay, eventDayKey, isEnduroSnapshot, publicDisplayName } from '@mxpro/shared';
import { PUBLIC_EVENT_STATUSES } from './live-event.service.ts';
import { type LiveLogger, type ResolvedCategory, type ResolvedHeat, resolveHeat } from './live-heat.service.ts';

/**
 * Geral do dia de uma categoria (spec §5.1): soma as baterias do dia já largadas e não canceladas, na ordem
 * da largada, cada uma com a config dela (reaproveita `resolveHeat`, a mesma resolução do ao vivo da bateria).
 * `categoryId` é o do catálogo. Devolve null se o evento não é público ou a categoria não está nele.
 *
 * Com a categoria OFFICIAL no dia (spec §5.5), serve o resultado congelado da revisão vigente, com o nome na
 * forma pública da configuração ATUAL; os eventos que chegarem depois não mudam o que o público vê.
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
      categories: { where: { categoryId }, select: { id: true, modality: true } },
      heats: { where: { status: { not: 'CANCELED' }, categories: { some: { eventCategory: { categoryId } } } }, select: { id: true } },
    },
  });
  const eventCategory = event?.categories[0];
  if (!event || !eventCategory) return null;

  const latest = await db.officialResult.findFirst({
    where: { eventCategoryId: eventCategory.id, day },
    orderBy: { revision: 'desc' },
    select: { revision: true, officializedAt: true, reopenedAt: true, snapshot: true },
  });
  if (latest && latest.reopenedAt === null) {
    const settings = await db.settings.findUnique({ where: { id: SETTINGS_ID }, select: { publicNameDisplay: true } });
    const official = { revision: latest.revision, officializedAt: latest.officializedAt.getTime() };
    return liveDayFromSnapshot(latest.snapshot as unknown as AnyOfficialSnapshot, official, settings?.publicNameDisplay ?? 'FULL_NAME');
  }

  // Enduro não tem ao vivo (spec §6.5): enquanto não há oficial, o dia é provisório e sem linhas.
  if (eventCategory.modality === 'ENDURO') return { categoryId, day, heatIds: [], provisional: true, official: null, rows: [] };

  const resolved = (await Promise.all(event.heats.map((h) => resolveHeat(db, h.id, log)))).flatMap((r) => (r ? [r] : []));
  const inDay = resolved.filter((r) => heatDayKey(r) === day);
  return liveDayFromResolved(inDay, categoryId, eventCategory.id, day);
}

/** Geral do dia a partir do snapshot oficial: só nº, nome na forma pública, equipe e dados de prova. */
export function liveDayFromSnapshot(snapshot: AnyOfficialSnapshot, official: NonNullable<LiveDayDto['official']>, nameMode: PublicNameDisplay): LiveDayDto {
  // Enduro: sem baterias; a célula sintética `enduro-day` não corresponde a nenhuma bateria da tela.
  if (isEnduroSnapshot(snapshot)) {
    return {
      categoryId: snapshot.category.categoryId,
      day: snapshot.day,
      heatIds: [],
      provisional: false,
      official,
      rows: snapshot.dayStandings.map((r) => ({
        position: r.position,
        raceNumber: r.raceNumber,
        displayName: publicDisplayName(r.fullName, nameMode),
        team: r.team,
        totalPoints: r.totalPoints,
        heats: [],
      })),
    };
  }
  return {
    categoryId: snapshot.category.categoryId,
    day: snapshot.day,
    heatIds: snapshot.heats.map((h) => h.heatId),
    provisional: false,
    official,
    rows: snapshot.dayStandings.map((r) => ({
      position: r.position,
      raceNumber: r.raceNumber,
      displayName: publicDisplayName(r.fullName, nameMode),
      team: r.team,
      totalPoints: r.totalPoints,
      heats: r.heats,
    })),
  };
}

/** Dia local da bateria: o da largada efetiva ou, sem ela, o do horário previsto (null sem nenhum dos dois). */
export function heatDayKey(r: ResolvedHeat): string | null {
  const base = r.startedAt ?? r.heat.scheduledAt?.getTime() ?? null;
  return base === null ? null : eventDayKey(base, r.heat.timeZone);
}

/** Uma bateria que entra na geral do dia da categoria: largada, com config e resultado do motor. */
export interface PlayedHeat {
  resolved: ResolvedHeat;
  category: ResolvedCategory;
  result: HeatResult;
  config: MotocrossConfigV1;
}

/**
 * Parte comum da geral do dia ao vivo e do snapshot oficial: escolhe as baterias jogadas (largadas, na ordem
 * da largada) e chama `computeDayStandings` UMA vez. Ninguém mais recalcula posição ou pontos.
 */
export function dayStandingsFromResolved(inDay: ResolvedHeat[], categoryId: string, eventCategoryId: string): { played: PlayedHeat[]; standings: DayStandings } {
  const played: PlayedHeat[] = inDay
    .filter((r) => r.startedAt !== null)
    .sort((a, b) => a.startedAt! - b.startedAt! || a.heat.name.localeCompare(b.heat.name, 'pt-BR'))
    .flatMap((r) => {
      const cat = r.categories.find((c) => c.categoryId === categoryId);
      return cat?.result && cat.config ? [{ resolved: r, category: cat, result: cat.result, config: cat.config }] : [];
    });
  const standings = computeDayStandings({
    categoryId: eventCategoryId,
    heats: played.map(({ resolved, result, config }) => ({ heatId: resolved.heat.id, result, config })),
  });
  return { played, standings };
}

/**
 * Geral do dia a partir das baterias já resolvidas daquele dia (sem as canceladas). Separado de
 * `computeLiveDay` para o painel do organizador (fase 6b) usar o mesmo cálculo com evento em rascunho.
 */
export function liveDayFromResolved(inDay: ResolvedHeat[], categoryId: string, eventCategoryId: string, day: string): LiveDayDto {
  // Provisório enquanto alguma bateria da categoria no dia (inclusive a não largada) não tiver bandeirada.
  const provisional = inDay.some((r) => r.status !== 'FINISHED');
  const { played, standings } = dayStandingsFromResolved(inDay, categoryId, eventCategoryId);
  const people = new Map(played.flatMap((p) => [...p.resolved.people]));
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

  return { categoryId, day, heatIds: played.map((p) => p.resolved.heat.id), provisional, official: null, rows };
}
