import type { PrismaClient } from '@mxpro/db';
import { effectiveTimingEvents, resolveTimingEvents, type TimingEventInput } from '@mxpro/rules-engine';
import type {
  CategoryDayState,
  CategoryDayDetailDto,
  CategoryDaySummaryDto,
  LiveDayDto,
  OfficialRevisionDto,
  OfficialSnapshot,
  ReviewPersonDto,
  TimingEventDto,
  UndoableEventDto,
  UnresolvedGroupDto,
} from '@mxpro/shared';
import { AppError } from '../errors.ts';
import { currentEnduroTimes, enduroDays } from '../enduro/enduro-times.service.ts';
import { byName, existingEvent } from '../events/event-guard.ts';
import { heatDayKey, liveDayFromResolved } from '../live/live-day.service.ts';
import { type LiveLogger, type ResolvedHeat, liveHeatFromResolved, resolveHeat } from '../live/live-heat.service.ts';

/**
 * "Categoria no dia" do organizador (spec §5.1): a chave é (categoria do evento, dia local). Tudo é derivado
 * das baterias resolvidas pelo mesmo `resolveHeat` do ao vivo, então tela, ao vivo e oficial não divergem.
 */

type HeatStatus = ResolvedHeat['status'];

/** Tipos que o painel deixa desfazer: os que mudam o resultado de um piloto. */
export const UNDOABLE_TYPES: readonly TimingEventDto['type'][] = ['LAP_PASS', 'PENALTY', 'DSQ', 'LINK'];

/**
 * Estado derivado (spec §5.1), nunca gravado, nesta precedência:
 * - OFFICIAL: a última revisão existe e não foi reaberta. Vale mesmo se depois surgiu ou reabriu uma bateria
 *   no dia: o oficial continua de pé e o painel mostra o aviso `heatsChanged` (spec §5.4);
 * - PENDING: alguma bateria não está encerrada nem cancelada, ou nenhuma está encerrada;
 * - READY: os outros casos.
 */
export function categoryDayState(statuses: readonly HeatStatus[], latest: Pick<OfficialRevisionDto, 'reopenedAt'> | null): CategoryDayState {
  if (latest && latest.reopenedAt === null) return 'OFFICIAL';
  if (statuses.some((s) => s !== 'FINISHED' && s !== 'CANCELED') || !statuses.includes('FINISHED')) return 'PENDING';
  return 'READY';
}

/** Baterias que contam para o total e para as pendências: as não canceladas (o resultado delas entra no dia). */
export const activeHeats = (heats: ResolvedHeat[]) => heats.filter((h) => h.status !== 'CANCELED');

/** Passagens não identificadas pendentes da categoria no dia: as mesmas na lista do painel e no 409 de oficializar. */
export const unresolvedOf = (heats: ResolvedHeat[]): UnresolvedGroupDto[] => activeHeats(heats).flatMap((h) => h.unresolved);

/** Revisões oficiais de um evento, por "categoria|dia", em ordem crescente de revisão. */
export async function loadRevisions(db: PrismaClient, eventId: string, filter: { eventCategoryId?: string; day?: string } = {}) {
  const rows = await db.officialResult.findMany({
    where: { eventId, ...filter },
    orderBy: { revision: 'asc' },
    select: {
      id: true,
      eventCategoryId: true,
      day: true,
      revision: true,
      officializedAt: true,
      officializedBy: { select: { name: true } },
      reopenedAt: true,
      reopenedBy: { select: { name: true } },
      reopenReason: true,
    },
  });
  const byKey = new Map<string, OfficialRevisionDto[]>();
  for (const r of rows) {
    const key = `${r.eventCategoryId}|${r.day}`;
    const dto: OfficialRevisionDto = {
      id: r.id,
      revision: r.revision,
      officializedAt: r.officializedAt.getTime(),
      officializedBy: r.officializedBy.name,
      reopenedAt: r.reopenedAt?.getTime() ?? null,
      reopenedBy: r.reopenedBy?.name ?? null,
      reopenReason: r.reopenReason,
    };
    byKey.set(key, [...(byKey.get(key) ?? []), dto]);
  }
  return byKey;
}

/** true quando a última revisão da categoria no dia existe e não foi reaberta (bloqueia correções). */
export async function isCategoryDayOfficial(db: PrismaClient, eventCategoryId: string, day: string): Promise<boolean> {
  const latest = await db.officialResult.findFirst({ where: { eventCategoryId, day }, orderBy: { revision: 'desc' }, select: { reopenedAt: true } });
  return latest !== null && latest.reopenedAt === null;
}

const resolveAll = async (db: PrismaClient, heatIds: string[], log?: LiveLogger) =>
  (await Promise.all(heatIds.map((id) => resolveHeat(db, id, log, { includeNonPublic: true })))).flatMap((r) => (r ? [r] : []));

/** Ordem de exibição das baterias no dia: horário (largada ou previsto) e depois o nome. */
const heatOrder = (a: ResolvedHeat, b: ResolvedHeat) =>
  (a.startedAt ?? a.heat.scheduledAt?.getTime() ?? 0) - (b.startedAt ?? b.heat.scheduledAt?.getTime() ?? 0) ||
  a.heat.name.localeCompare(b.heat.name, 'pt-BR');

/**
 * Baterias do evento que incluem a categoria e cujo dia é `day`, inclusive as canceladas (contam para o estado).
 * Aceita evento em rascunho.
 */
export async function categoryDayHeats(db: PrismaClient, eventId: string, eventCategoryId: string, day: string, log?: LiveLogger): Promise<ResolvedHeat[]> {
  const heats = await db.heat.findMany({ where: { eventId, categories: { some: { eventCategoryId } } }, select: { id: true } });
  return (await resolveAll(db, heats.map((h) => h.id), log)).filter((r) => heatDayKey(r) === day).sort(heatOrder);
}

interface CategoryRef {
  eventCategoryId: string;
  categoryId: string;
  categoryName: string;
}

async function summarize(db: PrismaClient, cat: CategoryRef, day: string, heats: ResolvedHeat[], revisions: OfficialRevisionDto[]): Promise<CategoryDaySummaryDto> {
  const current = revisions.at(-1) ?? null;
  // Bateria cancelada não conta no total nem nas pendências: o resultado dela não entra no dia.
  const active = activeHeats(heats);
  const state = categoryDayState(heats.map((h) => h.status), current);
  const drift = state === 'OFFICIAL' ? await officialDrift(db, cat, heats, current!.id) : { lateEventCount: 0, heatsChanged: false };
  return {
    eventCategoryId: cat.eventCategoryId,
    categoryId: cat.categoryId,
    categoryName: cat.categoryName,
    day,
    state,
    heatsFinished: active.filter((h) => h.status === 'FINISHED').length,
    heatsTotal: active.length,
    // Soma os grupos de TODAS as baterias da categoria no dia: a passagem não identificada de uma bateria
    // mista bloqueia todas as categorias dela, porque não se sabe de quem é (spec §5.1).
    unresolvedCount: unresolvedOf(heats).length,
    current,
    ...drift,
  };
}

/**
 * Instantes de chegada (`serverReceivedAt`, ms) dos eventos que entram no "corte" da categoria (spec §5.4):
 * os da bateria toda (`HEAT_START`, `FINISH_FLAG`), os de inscrições desta categoria (já com o vínculo
 * aplicado), os não identificados e os `LINK`/`UNDO` que mexem em algum desses. Evento de piloto de outra
 * categoria numa bateria mista fica de fora, para não gerar aviso falso.
 */
export async function categoryEventStamps(db: PrismaClient, heatIds: string[], eventCategoryId: string): Promise<number[]> {
  if (heatIds.length === 0) return [];
  const rows = await db.timingEvent.findMany({
    where: { heatId: { in: heatIds } },
    select: { id: true, heatId: true, type: true, registrationId: true, deviceTimestamp: true, serverReceivedAt: true, payload: true },
  });
  const regIds = [...new Set(rows.flatMap((r) => (r.registrationId ? [r.registrationId] : [])))];
  const mine = new Set(
    (await db.registration.findMany({ where: { id: { in: regIds }, eventCategoryId }, select: { id: true } })).map((r) => r.id),
  );

  const stamps: number[] = [];
  for (const heatId of heatIds) {
    const heatRows = rows.filter((r) => r.heatId === heatId);
    const raw: TimingEventInput[] = heatRows.map((r) => ({ id: r.id, type: r.type, registrationId: r.registrationId, deviceTimestamp: r.deviceTimestamp.getTime(), payload: (r.payload ?? {}) as TimingEventInput['payload'] }));
    const byId = new Map(raw.map((e) => [e.id, e]));
    const owner = new Map(resolveTimingEvents(raw).map((e) => [e.id, e.registrationId]));
    const affects = (id: string | undefined, depth = 0): boolean => {
      const e = id === undefined ? undefined : byId.get(id);
      if (!e || depth > raw.length) return false;
      if (e.type === 'HEAT_START' || e.type === 'FINISH_FLAG') return true;
      if (e.type === 'LINK') return e.registrationId !== null && mine.has(e.registrationId);
      if (e.type === 'UNDO') return affects(e.payload?.undoneEventId, depth + 1);
      const reg = owner.get(e.id) ?? null;
      return reg === null || mine.has(reg); // não identificado: pode ser de qualquer categoria da bateria
    };
    for (const r of heatRows) if (affects(r.id)) stamps.push(r.serverReceivedAt.getTime());
  }
  return stamps;
}

/**
 * Avisos da revisão vigente (spec §5.4):
 * - `lateEventCount`: eventos do corte que chegaram depois do último considerado, mais a diferença de contagem
 *   (cobre evento gravado no mesmo milissegundo do corte);
 * - `heatsChanged`: as baterias do snapshot não estão mais todas encerradas no dia, ou surgiu outra bateria que
 *   entraria no resultado (criada, reaberta ou encerrada depois).
 */
async function officialDrift(db: PrismaClient, cat: CategoryRef, heats: ResolvedHeat[], revisionId: string): Promise<{ lateEventCount: number; heatsChanged: boolean }> {
  const rev = await db.officialResult.findUnique({ where: { id: revisionId }, select: { snapshot: true, lastEventReceivedAt: true, eventCount: true } });
  if (!rev) return { lateEventCount: 0, heatsChanged: false };
  const frozen = new Set((rev.snapshot as unknown as OfficialSnapshot).heats.map((h) => h.heatId));
  const current = new Map(heats.map((h) => [h.heat.id, h]));
  const wouldPlay = (h: ResolvedHeat) => h.startedAt !== null && h.categories.some((c) => c.categoryId === cat.categoryId && c.result && c.config);
  const heatsChanged =
    [...frozen].some((id) => current.get(id)?.status !== 'FINISHED') ||
    heats.some((h) => !frozen.has(h.heat.id) && h.status !== 'CANCELED' && (h.status !== 'FINISHED' || wouldPlay(h)));

  const stamps = await categoryEventStamps(db, [...frozen], cat.eventCategoryId);
  const cut = rev.lastEventReceivedAt?.getTime() ?? Number.NEGATIVE_INFINITY;
  const after = stamps.filter((t) => t > cut).length;
  return { lateEventCount: after + Math.max(0, stamps.length - after - rev.eventCount), heatsChanged };
}

/** Uma entrada por (categoria do evento × dia com bateria), em ordem de dia e de nome da categoria. */
export async function listCategoryDays(db: PrismaClient, eventId: string, log?: LiveLogger): Promise<CategoryDaySummaryDto[]> {
  const event = await existingEvent(db, eventId);
  const [heats, revisions] = await Promise.all([
    db.heat.findMany({ where: { eventId }, select: { id: true } }),
    loadRevisions(db, eventId),
  ]);
  const resolved = await resolveAll(db, heats.map((h) => h.id), log);

  const groups = new Map<string, { cat: CategoryRef; day: string; heats: ResolvedHeat[] }>();
  for (const r of resolved) {
    const day = heatDayKey(r);
    if (day === null) continue; // sem largada nem horário previsto: ainda não tem dia
    for (const c of r.categories) {
      const key = `${c.eventCategoryId}|${day}`;
      const group = groups.get(key) ?? { cat: { eventCategoryId: c.eventCategoryId, categoryId: c.categoryId, categoryName: c.categoryName }, day, heats: [] };
      group.heats.push(r);
      groups.set(key, group);
    }
  }
  const nameOrder = byName<CategoryRef>((c) => c.categoryName);
  const heatItems = await Promise.all(
    [...groups.values()].map(async (g) => ({ day: g.day, cat: g.cat, summary: await summarize(db, g.cat, g.day, g.heats, revisions.get(`${g.cat.eventCategoryId}|${g.day}`) ?? []) })),
  );
  const enduroItems = await enduroSummaries(db, event, revisions);
  return [...heatItems, ...enduroItems].sort((a, b) => a.day.localeCompare(b.day) || nameOrder(a.cat, b.cat)).map((i) => i.summary);
}

/**
 * Enduro não tem bateria: o dia vem dos tempos digitados. Um item por dia do evento que tenha tempo
 * (ou o primeiro dia, se ainda não há nenhum). READY = tem tempo vigente; OFFICIAL = oficial vigente.
 */
async function enduroSummaries(
  db: PrismaClient,
  event: Awaited<ReturnType<typeof existingEvent>>,
  revisions: Map<string, OfficialRevisionDto[]>,
): Promise<{ day: string; cat: CategoryRef; summary: CategoryDaySummaryDto }[]> {
  const cats = await db.eventCategory.findMany({
    where: { eventId: event.id, modality: 'ENDURO', raceConfigs: { some: {} } },
    select: { id: true, category: { select: { id: true, name: true } } },
  });
  const eventDays = enduroDays(event);
  const out: { day: string; cat: CategoryRef; summary: CategoryDaySummaryDto }[] = [];
  for (const ec of cats) {
    const cat: CategoryRef = { eventCategoryId: ec.id, categoryId: ec.category.id, categoryName: ec.category.name };
    const withTimes = new Set((await db.enduroStageTime.findMany({ where: { eventCategoryId: ec.id }, distinct: ['day'], select: { day: true } })).map((r) => r.day));
    const days = eventDays.filter((d) => withTimes.has(d));
    for (const day of days.length > 0 ? days : eventDays.slice(0, 1)) {
      const current = revisions.get(`${ec.id}|${day}`)?.at(-1) ?? null;
      const hasTimes = (await currentEnduroTimes(db, ec.id, day)).size > 0;
      const state: CategoryDayState = current && current.reopenedAt === null ? 'OFFICIAL' : hasTimes ? 'READY' : 'PENDING';
      out.push({
        day,
        cat,
        summary: { ...cat, day, state, heatsFinished: 0, heatsTotal: 0, unresolvedCount: 0, current, lateEventCount: 0, heatsChanged: false },
      });
    }
  }
  return out;
}

/** Inscrições que podem receber correção ou vínculo: as já resolvidas na bateria e as demais das categorias dela. */
async function reviewPeople(db: PrismaClient, r: ResolvedHeat): Promise<ReviewPersonDto[]> {
  const ecIds = r.categories.map((c) => c.eventCategoryId);
  // O front acha a inscrição de cada linha por (categoria do catálogo, nº): numa bateria mista o nº se repete.
  const catalogOf = new Map(r.categories.map((c) => [c.eventCategoryId, c.categoryId]));
  const others = await db.registration.findMany({
    where: { eventCategoryId: { in: ecIds }, status: { not: 'CANCELED' }, id: { notIn: [...r.people.keys()] } },
    select: { id: true, raceNumber: true, team: true, eventCategoryId: true, pilot: { select: { name: true } } },
  });
  const list: ReviewPersonDto[] = [
    ...[...r.people].map(([registrationId, p]) => ({
      registrationId,
      raceNumber: p.raceNumber,
      fullName: p.fullName,
      team: p.team,
      categoryId: catalogOf.get(p.eventCategoryId)!,
    })),
    ...others.map((o) => ({ registrationId: o.id, raceNumber: o.raceNumber, fullName: o.pilot.name, team: o.team, categoryId: catalogOf.get(o.eventCategoryId)! })),
  ];
  return list.sort((a, b) => a.raceNumber.localeCompare(b.raceNumber, 'pt-BR', { numeric: true }) || a.registrationId.localeCompare(b.registrationId));
}

/**
 * Lançamentos efetivos que podem ser desfeitos, já com o vínculo aplicado (a passagem vinculada a C aparece
 * em C). Lê os eventos brutos porque `resolveTimingEvents` tira os `LINK` da lista, e o vínculo também pode
 * ser desfeito.
 */
export async function undoableEvents(db: PrismaClient, heatIds: string[]): Promise<UndoableEventDto[]> {
  const rows = await db.timingEvent.findMany({
    where: { heatId: { in: heatIds } },
    select: { id: true, heatId: true, type: true, registrationId: true, deviceTimestamp: true, payload: true },
  });
  const list: UndoableEventDto[] = [];
  for (const heatId of heatIds) {
    const raw: (TimingEventInput & { heatId: string })[] = rows
      .filter((r) => r.heatId === heatId)
      .map((r) => ({ id: r.id, heatId: r.heatId, type: r.type, registrationId: r.registrationId, deviceTimestamp: r.deviceTimestamp.getTime(), payload: (r.payload ?? {}) as TimingEventInput['payload'] }));
    const owner = new Map(resolveTimingEvents(raw).map((e) => [e.id, e.registrationId]));
    // `effectiveTimingEvents` tira os desfeitos (inclusive LINK desfeito) e os próprios UNDO.
    for (const e of effectiveTimingEvents(raw)) {
      if (!UNDOABLE_TYPES.includes(e.type)) continue;
      list.push({
        heatId,
        id: e.id,
        type: e.type,
        registrationId: e.type === 'LINK' ? e.registrationId : (owner.get(e.id) ?? null),
        raceNumber: e.payload?.raceNumber ?? null,
        at: e.deviceTimestamp,
        reason: e.payload?.reason ?? null,
      });
    }
  }
  return list;
}

/** Detalhe da categoria no dia para a tela de revisão (spec §6). */
export async function getCategoryDayDetail(db: PrismaClient, eventId: string, eventCategoryId: string, day: string, now: Date, log?: LiveLogger): Promise<CategoryDayDetailDto> {
  await existingEvent(db, eventId);
  const ec = await db.eventCategory.findFirst({ where: { id: eventCategoryId, eventId }, select: { id: true, category: { select: { id: true, name: true } } } });
  if (!ec) throw new AppError(404, 'CATEGORY_NOT_FOUND', 'Categoria não encontrada.');
  const heats = await categoryDayHeats(db, eventId, eventCategoryId, day, log);
  if (heats.length === 0) throw new AppError(404, 'DAY_NOT_FOUND', 'Esta categoria não tem baterias neste dia.');

  const revisions = (await loadRevisions(db, eventId, { eventCategoryId, day })).get(`${eventCategoryId}|${day}`) ?? [];
  const summary = await summarize(db, { eventCategoryId, categoryId: ec.category.id, categoryName: ec.category.name }, day, heats, revisions);
  const active = activeHeats(heats);

  const heatDtos = await Promise.all(
    active.map(async (r) => ({ ...liveHeatFromResolved(r, now.getTime(), now)!, people: await reviewPeople(db, r) })),
  );
  const current = summary.state === 'OFFICIAL' ? summary.current : null;
  const dayDto: LiveDayDto = {
    ...liveDayFromResolved(active, ec.category.id, eventCategoryId, day),
    official: current ? { revision: current.revision, officializedAt: current.officializedAt } : null,
  };

  // Desfazíveis desta categoria: os lançamentos dos pilotos dela (os não identificados têm o quadro próprio).
  const mine = new Set(active.flatMap((r) => [...r.people].filter(([, p]) => p.eventCategoryId === eventCategoryId).map(([id]) => id)));
  const raceNumbers = new Map(active.flatMap((r) => [...r.people].map(([id, p]) => [id, p.raceNumber] as const)));
  const events = (await undoableEvents(db, active.map((r) => r.heat.id)))
    .filter((e) => e.registrationId !== null && mine.has(e.registrationId))
    .map((e) => ({ ...e, raceNumber: raceNumbers.get(e.registrationId!) ?? e.raceNumber }))
    .sort((a, b) => a.at - b.at || a.id.localeCompare(b.id));

  return { summary, heats: heatDtos, unresolved: unresolvedOf(heats), day: dayDto, revisions, events };
}
