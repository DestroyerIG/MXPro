import type { Prisma, PrismaClient } from '@mxpro/db';
import {
  type CategoryStandingsDto,
  type NextStageDto,
  type AnyOfficialSnapshot,
  type PilotHistoryItemDto,
  type PilotSummaryDto,
  eventDayKey,
  isEnduroSnapshot,
  isRegistrationOpen,
} from '@mxpro/shared';
import { AppError } from '../errors.ts';
import { activeWhere } from '../registrations/registrations.service.ts';
import { championshipStandings, countingEvents } from './standings.service.ts';

/**
 * Área do piloto (fase 7, spec §7.3). Tudo é sempre do próprio piloto da sessão: o `pilotId` vem
 * da rota (usuário logado), nunca da URL. Pontos e posições vêm dos oficiais vigentes e do mesmo
 * cálculo de ranking do painel (`championshipStandings`); aqui nada é recalculado.
 */

export const notInChampionship = () =>
  new AppError(404, 'NOT_IN_CHAMPIONSHIP', 'Você não disputa esta categoria neste campeonato.');

const collator = new Intl.Collator('pt-BR', { sensitivity: 'base' });
/** Data do calendário (coluna DATE) → "AAAA-MM-DD". */
const fromDate = (d: Date) => d.toISOString().slice(0, 10);

/** Item do histórico com o id do campeonato (o DTO só leva o nome). */
interface HistoryEntry {
  championshipId: string | null;
  item: PilotHistoryItemDto;
  /** Posições por bateria, para vitórias e pódios. No Enduro, uma só: a do dia (célula `enduro-day`). */
  heatPositions: (number | null)[];
}

async function historyEntries(db: PrismaClient, pilotId: string): Promise<HistoryEntry[]> {
  const registrations = await db.registration.findMany({ where: { pilotId }, select: { id: true, eventCategoryId: true } });
  if (registrations.length === 0) return [];
  const mine = new Set(registrations.map((r) => r.id));

  const officials = await db.officialResult.findMany({
    where: { reopenedAt: null, eventCategoryId: { in: [...new Set(registrations.map((r) => r.eventCategoryId))] } },
    select: {
      eventId: true,
      eventCategoryId: true,
      day: true,
      revision: true,
      snapshot: true,
      event: { select: { name: true, stageNumber: true, championshipId: true, championship: { select: { name: true } } } },
      eventCategory: { select: { category: { select: { id: true, name: true } } } },
    },
  });
  // Vigente: a maior revisão não reaberta de cada (categoria do evento, dia).
  const latest = new Map<string, (typeof officials)[number]>();
  for (const o of officials) {
    const key = `${o.eventCategoryId}|${o.day}`;
    const current = latest.get(key);
    if (!current || current.revision < o.revision) latest.set(key, o);
  }

  const entries: HistoryEntry[] = [];
  for (const o of latest.values()) {
    const snapshot = o.snapshot as unknown as AnyOfficialSnapshot;
    const dayRow = snapshot.dayStandings.find((r) => mine.has(r.registrationId));
    if (!dayRow) continue;
    const category = o.eventCategory.category;
    entries.push({
      championshipId: o.event.championshipId,
      heatPositions: dayRow.heats.flatMap((h) => (h ? [h.position] : [])),
      item: {
        eventId: o.eventId,
        eventName: o.event.name,
        championshipName: o.event.championship?.name ?? null,
        stageNumber: o.event.stageNumber,
        categoryId: category.id,
        categoryName: category.name,
        day: o.day,
        position: dayRow.position,
        totalPoints: dayRow.totalPoints,
        // `dayRow.heats[i]` corresponde a `snapshot.heats[i]`; célula nula = não correu aquela bateria.
        // Enduro não tem bateria: a lista fica vazia e o dia conta como uma só (ver `dayHeats`).
        heats: isEnduroSnapshot(snapshot)
          ? []
          : dayRow.heats.flatMap((h, i) =>
              h ? [{ name: snapshot.heats[i]?.name ?? `Bateria ${i + 1}`, status: h.status, position: h.position, points: h.points }] : [],
            ),
        officialPdfUrl: `/api/public/live/events/${o.eventId}/official/${category.id}/${o.day}.pdf`,
      },
    });
  }
  // Dia mais recente primeiro; no mesmo dia, pelo nome da categoria.
  return entries.sort((a, b) => (a.item.day < b.item.day ? 1 : a.item.day > b.item.day ? -1 : collator.compare(a.item.categoryName, b.item.categoryName)));
}

export async function pilotHistory(db: PrismaClient, pilotId: string): Promise<PilotHistoryItemDto[]> {
  return (await historyEntries(db, pilotId)).map((e) => e.item);
}

export async function pilotSummary(db: PrismaClient, pilotId: string, now: Date): Promise<PilotSummaryDto> {
  const entries = await historyEntries(db, pilotId);
  const heatPositions = entries.flatMap((e) => e.heatPositions);
  const dayPositions = entries.map((e) => e.item.position).filter((p): p is number => p !== null);

  // Campeonatos do piloto: os do histórico e os das inscrições ativas.
  const activeRegistrations = await db.registration.findMany({
    where: { pilotId, ...activeWhere(now) },
    select: { event: { select: { championshipId: true, stageNumber: true, status: true } }, eventCategory: { select: { categoryId: true } } },
  });
  const championshipIds = new Set<string>();
  for (const e of entries) if (e.championshipId) championshipIds.add(e.championshipId);
  // Pares (campeonato, categoria) de inscrições ativas em etapa que conta (mesma definição do `countingEvents`):
  // o piloto ainda sem pontos também precisa poder abrir o ranking da categoria.
  const activePairs = new Set<string>();
  for (const r of activeRegistrations) {
    if (!r.event.championshipId) continue;
    championshipIds.add(r.event.championshipId);
    if (r.event.stageNumber !== null && r.event.status !== 'DRAFT' && r.event.status !== 'CANCELED') {
      activePairs.add(`${r.event.championshipId}|${r.eventCategory.categoryId}`);
    }
  }

  const championships: PilotSummaryDto['championships'] = [];
  for (const id of championshipIds) {
    const standings = await championshipStandings(db, id, { nameMode: 'FULL', now });
    for (const category of standings.categories) {
      const row = category.rows.find((r) => r.pilotId === pilotId);
      if (!row && !activePairs.has(`${id}|${category.categoryId}`)) continue;
      championships.push({
        championshipId: id,
        championshipName: standings.championship.name,
        season: standings.championship.season,
        categoryId: category.categoryId,
        categoryName: category.categoryName,
        position: row?.position ?? null,
        total: row?.total ?? 0,
      });
    }
  }
  championships.sort(
    (a, b) => b.season - a.season || collator.compare(a.championshipName, b.championshipName) || collator.compare(a.categoryName, b.categoryName),
  );

  return {
    stagesRaced: new Set(entries.map((e) => e.item.eventId)).size,
    heatWins: heatPositions.filter((p) => p === 1).length,
    podiums: heatPositions.filter((p) => p !== null && p <= 3).length,
    bestDayPosition: dayPositions.length > 0 ? Math.min(...dayPositions) : null,
    championships,
    nextStage: await nextStage(db, pilotId, [...championshipIds], now),
  };
}

const nextStageSelect = {
  id: true,
  name: true,
  stageNumber: true,
  startDate: true,
  timeZone: true,
  venue: true,
  city: true,
  state: true,
  status: true,
  registrationOpensAt: true,
  registrationClosesAt: true,
  registrationClosedEarly: true,
  championship: { select: { name: true } },
} satisfies Prisma.EventSelect;

/**
 * Próxima etapa (spec §7.3): evento PUBLICADO com a menor data de início que ainda não passou,
 * comparando com o "hoje" NO FUSO DE CADA EVENTO (no próprio dia ele ainda é a próxima).
 * Primeiro nos campeonatos do piloto; se não houver, o próximo evento com inscrições abertas.
 */
async function nextStage(db: PrismaClient, pilotId: string, championshipIds: string[], now: Date): Promise<NextStageDto | null> {
  // Margem de 2 dias para trás: nenhum fuso está mais de 14 h longe de UTC; o filtro exato é feito abaixo.
  const from = new Date(now.getTime() - 2 * 86_400_000);
  const upcoming = (where: Prisma.EventWhereInput) =>
    db.event.findMany({
      where: { status: 'PUBLISHED', startDate: { gte: from }, ...where },
      select: nextStageSelect,
      orderBy: [{ startDate: 'asc' }, { name: 'asc' }, { id: 'asc' }],
    });
  const notPast = (e: { startDate: Date; timeZone: string }) => fromDate(e.startDate) >= eventDayKey(now.getTime(), e.timeZone);

  let event = championshipIds.length > 0 ? (await upcoming({ championshipId: { in: championshipIds } })).find(notPast) : undefined;
  event ??= (await upcoming({ registrationClosedEarly: false })).find((e) => notPast(e) && isRegistrationOpen(e, now));
  if (!event) return null;

  const registration = await db.registration.findFirst({
    where: { pilotId, eventId: event.id, ...activeWhere(now) },
    select: { id: true },
    orderBy: { createdAt: 'asc' },
  });
  return {
    eventId: event.id,
    name: event.name,
    championshipName: event.championship?.name ?? null,
    stageNumber: event.stageNumber,
    startDate: fromDate(event.startDate),
    venue: event.venue,
    city: event.city,
    state: event.state,
    registrationOpen: isRegistrationOpen(event, now),
    registrationId: registration?.id ?? null,
  };
}

/**
 * Ranking de uma categoria visto pelo piloto. A checagem de acesso vem ANTES do cálculo e responde o
 * mesmo 404 para categoria alheia, inexistente ou campeonato que ele não disputa (não revela o que existe).
 * Tem acesso quem tem linha no ranking ou inscrição ativa nessa categoria em alguma etapa que conta.
 */
export async function pilotChampionshipStandings(
  db: PrismaClient,
  pilotId: string,
  championshipId: string,
  categoryId: string,
  now: Date = new Date(),
): Promise<CategoryStandingsDto> {
  const inCategory: Prisma.RegistrationWhereInput = { pilotId, eventCategory: { categoryId }, event: countingEvents(championshipId) };
  // Sem nenhuma inscrição nessa categoria do campeonato não há linha possível nem inscrição ativa.
  if ((await db.registration.count({ where: inCategory })) === 0) throw notInChampionship();
  const active = await db.registration.count({ where: { AND: [inCategory, activeWhere(now)] } });

  // Com inscrição nessa categoria em etapa que conta, o campeonato e a categoria existem: o service não dá 404.
  const standings = await championshipStandings(db, championshipId, { nameMode: 'PUBLIC', now, categoryId });
  const category = standings.categories[0]!;
  const hasRow = category.rows.some((r) => r.pilotId === pilotId);
  if (!hasRow && active === 0) throw notInChampionship();

  return {
    ...category,
    // Sem `pilotId` de ninguém (LGPD); só a marca na linha do próprio piloto.
    rows: category.rows.map(({ pilotId: rowPilotId, ...row }) => (rowPilotId === pilotId ? { ...row, isMe: true } : row)),
  };
}
