import { Prisma, type PrismaClient } from '@mxpro/db';
import { type TimingEventInput, effectiveTimingEvents, resolveTimingEvents } from '@mxpro/rules-engine';
import {
  type OfficialCorrection,
  type OfficialDayRow,
  type OfficialHeat,
  type OfficialRevisionDto,
  type OfficialRow,
  type EnduroOfficialSnapshot,
  type OfficialSnapshot,
  isEnduroSnapshot,
  reopenReasonSchema,
} from '@mxpro/shared';
import { z } from 'zod';
import { currentEnduroTimes } from '../enduro/enduro-times.service.ts';
import { AppError } from '../errors.ts';
import type { LiveHub } from '../live/live-bus.ts';
import { dayStandingsFromResolved } from '../live/live-day.service.ts';
import type { LiveLogger, ResolvedHeat } from '../live/live-heat.service.ts';
import { categoryDayHeats, categoryDayState, categoryEventStamps, unresolvedOf } from './category-day.service.ts';
import { parseCorrectionBody } from './corrections.service.ts';
import { buildEnduroSnapshot, enduroStamps } from './enduro-official.ts';

export { buildEnduroSnapshot };

/**
 * Oficializar e reabrir a categoria no dia (spec §5.4). O snapshot congela o MESMO cálculo do ao vivo
 * (`resolveHeat` + `computeDayStandings`); aqui nada recalcula posição, pontos ou diferença. Em
 * `official_results`, só os campos de reabertura são atualizados, uma única vez.
 */

export interface OfficialOptions {
  /** Relógio da API (`app.now()`): carimba a oficialização e a reabertura. */
  now: Date;
  /** Barramento do ao vivo: recebe a mensagem `official` depois do commit. */
  live?: Pick<LiveHub, 'publishOfficial'>;
  log?: LiveLogger;
}

const NOT_READY = () => new AppError(409, 'CATEGORY_DAY_NOT_READY', 'Ainda há baterias desta categoria em andamento neste dia.');
const ALREADY_OFFICIAL = () => new AppError(409, 'CATEGORY_DAY_OFFICIAL', 'Esta categoria já foi oficializada neste dia. Reabra para corrigir.');
const NOT_OFFICIAL = () => new AppError(409, 'NOT_OFFICIAL', 'Esta categoria não está oficializada neste dia.');
const OFFICIAL_NOT_FOUND = () => new AppError(404, 'OFFICIAL_NOT_FOUND', 'Resultado oficial não encontrado.');

interface CategoryInfo {
  event: OfficialSnapshot['event'];
  category: OfficialSnapshot['category'];
  modality: string;
}

/** Categoria do evento (404 se não for deste evento), com o que o snapshot guarda do evento e da categoria. */
async function categoryInfo(db: PrismaClient, eventId: string, eventCategoryId: string): Promise<CategoryInfo> {
  const ec = await db.eventCategory.findFirst({
    where: { id: eventCategoryId, eventId },
    select: { modality: true, category: { select: { id: true, name: true } }, event: { select: { id: true, name: true, timeZone: true } } },
  });
  if (!ec) throw new AppError(404, 'CATEGORY_NOT_FOUND', 'Categoria não encontrada.');
  return { event: ec.event, modality: ec.modality, category: { eventCategoryId, categoryId: ec.category.id, name: ec.category.name } };
}

async function dayHeats(db: PrismaClient, eventId: string, eventCategoryId: string, day: string, log?: LiveLogger): Promise<ResolvedHeat[]> {
  const heats = await categoryDayHeats(db, eventId, eventCategoryId, day, log);
  if (heats.length === 0) throw new AppError(404, 'DAY_NOT_FOUND', 'Esta categoria não tem baterias neste dia.');
  return heats;
}

/** Motivo mostrado para a penalidade ou o DSQ que a pista lançou sem motivo. */
const TRACK_REASON = 'Registrada na pista';

/**
 * Correções com motivo que valem nas baterias do snapshot: penalidade, DSQ, vínculo e desfazer de pilotos
 * desta categoria; o desfazer de passagem não identificada vira `DISCARD` (vale para todas as categorias
 * da bateria, porque não se sabia de quem era).
 */
async function corrections(db: PrismaClient, heats: ResolvedHeat[], eventCategoryId: string): Promise<OfficialCorrection[]> {
  if (heats.length === 0) return [];
  const rows = await db.timingEvent.findMany({
    where: { heatId: { in: heats.map((h) => h.heat.id) } },
    select: { id: true, heatId: true, type: true, registrationId: true, deviceTimestamp: true, payload: true },
  });
  const regIds = [...new Set(rows.flatMap((r) => (r.registrationId ? [r.registrationId] : [])))];
  // Pode haver lançamento de quem já não está no resultado (ex.: passagem desfeita): o banco completa os nomes.
  const regs = await db.registration.findMany({
    where: { id: { in: regIds }, eventCategoryId },
    select: { id: true, raceNumber: true, pilot: { select: { name: true } } },
  });
  const pilots = new Map(regs.map((r) => [r.id, { raceNumber: r.raceNumber, fullName: r.pilot.name }]));

  const list: OfficialCorrection[] = [];
  for (const h of heats) {
    const raw: TimingEventInput[] = rows
      .filter((r) => r.heatId === h.heat.id)
      .map((r) => ({ id: r.id, type: r.type, registrationId: r.registrationId, deviceTimestamp: r.deviceTimestamp.getTime(), payload: (r.payload ?? {}) as TimingEventInput['payload'] }));
    const byId = new Map(raw.map((e) => [e.id, e]));
    const owner = new Map(resolveTimingEvents(raw).map((e) => [e.id, e.registrationId]));
    // Um UNDO nunca é desfeito (o motor não deixa), então todos os UNDO valem; dos demais, só os efetivos.
    const candidates = [...effectiveTimingEvents(raw), ...raw.filter((e) => e.type === 'UNDO')].sort(
      (a, b) => a.deviceTimestamp - b.deviceTimestamp || a.id.localeCompare(b.id),
    );
    const base = { heatId: h.heat.id, heatName: h.heat.name };
    for (const e of candidates) {
      const given = e.payload?.reason?.trim() || null;
      // A pista lança penalidade (a padrão, "+10 s") e DSQ sem motivo; no documento oficial elas aparecem com
      // um texto padrão, senão o total do piloto mudaria sem explicação. Vincular e desfazer sempre têm motivo.
      const reason = given ?? (e.type === 'PENALTY' || e.type === 'DSQ' ? TRACK_REASON : null);
      if (!reason) continue;
      const at = e.deviceTimestamp;
      if (e.type === 'PENALTY' || e.type === 'DSQ' || e.type === 'LINK') {
        const who = pilots.get((e.type === 'LINK' ? e.registrationId : owner.get(e.id)) ?? '');
        if (!who) continue;
        list.push({ ...base, ...who, kind: e.type, penaltyMs: e.type === 'PENALTY' ? (e.payload?.penaltyMs ?? null) : null, reason, at });
      } else if (e.type === 'UNDO') {
        const target = byId.get(e.payload?.undoneEventId ?? '');
        if (!target) continue;
        const reg = target.type === 'LINK' ? target.registrationId : (owner.get(target.id) ?? null);
        if (reg === null) {
          const raceNumber = target.payload?.raceNumber;
          if (raceNumber) list.push({ ...base, raceNumber, fullName: null, kind: 'DISCARD', penaltyMs: null, reason, at });
          continue;
        }
        const who = pilots.get(reg);
        if (who) list.push({ ...base, ...who, kind: 'UNDO', penaltyMs: null, reason, at });
      }
    }
  }
  return list;
}

/** Monta o snapshot a partir das baterias já resolvidas da categoria no dia (só as encerradas entram). */
async function assembleSnapshot(
  db: PrismaClient,
  info: CategoryInfo,
  day: string,
  heats: ResolvedHeat[],
): Promise<{ snapshot: OfficialSnapshot; lastEventReceivedAt: Date | null; eventCount: number }> {
  const { categoryId, eventCategoryId } = info.category;
  const finished = heats.filter((h) => h.status === 'FINISHED');
  const { played, standings } = dayStandingsFromResolved(finished, categoryId, eventCategoryId);
  const people = new Map(played.flatMap((p) => [...p.resolved.people]));
  const dayRow = new Map(standings.rows.map((r) => [r.registrationId, r]));

  const snapshotHeats: OfficialHeat[] = played.map((p, index) => {
    const rows: OfficialRow[] = (p.result.categories.find((c) => c.categoryId === eventCategoryId)?.rows ?? []).flatMap((row) => {
      const who = people.get(row.registrationId);
      if (!who) return [];
      return [
        {
          position: row.position,
          registrationId: row.registrationId,
          raceNumber: who.raceNumber,
          fullName: who.fullName,
          team: who.team,
          bike: who.bike,
          laps: row.laps,
          totalTimeMs: row.totalTimeMs,
          bestLapMs: row.bestLapMs,
          gap: row.gap,
          status: row.status,
          penaltyMs: row.penaltyMs,
          // Os pontos da bateria saem da geral do dia (o mesmo cálculo), nunca de uma conta repetida aqui.
          points: dayRow.get(row.registrationId)?.heats[index]?.points ?? 0,
        },
      ];
    });
    return {
      heatId: p.resolved.heat.id,
      name: p.resolved.heat.name,
      startedAt: p.resolved.startedAt!,
      flagAt: p.result.flagAt,
      configVersionId: p.category.configVersionId!,
      rows,
    };
  });

  const dayStandings: OfficialDayRow[] = standings.rows.flatMap((row) => {
    const who = people.get(row.registrationId);
    if (!who) return [];
    return [
      {
        position: row.position,
        registrationId: row.registrationId,
        raceNumber: who.raceNumber,
        fullName: who.fullName,
        team: who.team,
        bike: who.bike,
        totalPoints: row.totalPoints,
        heats: row.heats.map((h) => (h ? { heatId: h.heatId, status: h.status, position: h.position, points: h.points } : null)),
      },
    ];
  });

  const playedHeats = played.map((p) => p.resolved);
  const [list, stamps] = await Promise.all([
    corrections(db, playedHeats, eventCategoryId),
    categoryEventStamps(db, playedHeats.map((h) => h.heat.id), eventCategoryId),
  ]);
  const snapshot: OfficialSnapshot = { schemaVersion: 1, event: info.event, category: info.category, day, heats: snapshotHeats, dayStandings, corrections: list };
  return { snapshot, lastEventReceivedAt: stamps.length ? new Date(Math.max(...stamps)) : null, eventCount: stamps.length };
}

/** Snapshot oficial da categoria no dia, com o corte (`eventCount` e `lastEventReceivedAt`). Não grava nada. */
export async function buildSnapshot(
  db: PrismaClient,
  eventId: string,
  eventCategoryId: string,
  day: string,
): Promise<{ snapshot: OfficialSnapshot | EnduroOfficialSnapshot; lastEventReceivedAt: Date | null; eventCount: number }> {
  const info = await categoryInfo(db, eventId, eventCategoryId);
  if (info.modality === 'ENDURO') return { snapshot: await buildEnduroSnapshot(db, eventId, eventCategoryId, day), ...(await enduroStamps(db, eventCategoryId, day)) };
  return assembleSnapshot(db, info, day, await dayHeats(db, eventId, eventCategoryId, day));
}

async function revisionDto(db: PrismaClient, id: string): Promise<OfficialRevisionDto> {
  const r = await db.officialResult.findUniqueOrThrow({
    where: { id },
    select: {
      id: true,
      revision: true,
      officializedAt: true,
      officializedBy: { select: { name: true } },
      reopenedAt: true,
      reopenedBy: { select: { name: true } },
      reopenReason: true,
    },
  });
  return {
    id: r.id,
    revision: r.revision,
    officializedAt: r.officializedAt.getTime(),
    officializedBy: r.officializedBy.name,
    reopenedAt: r.reopenedAt?.getTime() ?? null,
    reopenedBy: r.reopenedBy?.name ?? null,
    reopenReason: r.reopenReason,
  };
}

const isUniqueViolation = (err: unknown) => err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002';

/**
 * Oficializa a categoria no dia como a revisão `max + 1`. Numa transação que trava as baterias da categoria
 * (`FOR UPDATE`, a mesma trava da ingestão da pista): dois cliques ao mesmo tempo passam um de cada vez, e o
 * segundo já vê a revisão do primeiro (409). O unique de revisão é a última garantia.
 */
export async function officialize(
  db: PrismaClient,
  eventId: string,
  eventCategoryId: string,
  day: string,
  userId: string,
  opts: OfficialOptions,
): Promise<OfficialRevisionDto> {
  const info = await categoryInfo(db, eventId, eventCategoryId);
  if (info.modality === 'ENDURO') return officializeEnduro(db, info, eventId, day, userId, opts);
  const heatIds = (await db.heat.findMany({ where: { eventId, categories: { some: { eventCategoryId } } }, select: { id: true }, orderBy: { id: 'asc' } })).map(
    (h) => h.id,
  );
  if (heatIds.length === 0) throw new AppError(404, 'DAY_NOT_FOUND', 'Esta categoria não tem baterias neste dia.');

  let id: string;
  let frozenHeatIds: string[] = [];
  try {
    id = await db.$transaction(
      async (tx) => {
        // Ordem fixa (por id) para duas transações nunca travarem uma à outra.
        await tx.$queryRaw`SELECT id FROM heats WHERE id IN (${Prisma.join(heatIds.map((h) => Prisma.sql`${h}::uuid`))}) ORDER BY id FOR UPDATE`;
        // A leitura das baterias usa o cliente comum: com a trava na mão, ninguém grava evento nelas até o commit.
        const heats = await dayHeats(db, eventId, eventCategoryId, day, opts.log);
        const latest = await tx.officialResult.findFirst({ where: { eventCategoryId, day }, orderBy: { revision: 'desc' }, select: { revision: true, reopenedAt: true } });
        const state = categoryDayState(heats.map((h) => h.status), latest && { reopenedAt: latest.reopenedAt?.getTime() ?? null });
        if (state === 'OFFICIAL') throw ALREADY_OFFICIAL();
        if (state === 'PENDING') throw NOT_READY();
        const unresolved = unresolvedOf(heats);
        if (unresolved.length > 0) throw new AppError(409, 'UNRESOLVED_PASSES', 'Há passagens não identificadas nesta categoria.', unresolved);

        const { snapshot, lastEventReceivedAt, eventCount } = await assembleSnapshot(db, info, day, heats);
        frozenHeatIds = snapshot.heats.map((h) => h.heatId);
        const revision = (latest?.revision ?? 0) + 1;
        const row = await tx.officialResult.create({
          data: {
            eventId,
            eventCategoryId,
            day,
            revision,
            officializedAt: opts.now,
            officializedById: userId,
            lastEventReceivedAt,
            eventCount,
            snapshot: snapshot as unknown as Prisma.InputJsonValue,
          },
          select: { id: true },
        });
        await tx.auditLog.create({
          data: {
            entityType: 'official_result',
            entityId: row.id,
            action: 'official.publish',
            after: { eventCategoryId, day, revision, eventCount, lastEventReceivedAt: lastEventReceivedAt?.toISOString() ?? null },
            userId,
          },
        });
        return row.id;
      },
      // Quem espera a trava conta no prazo da transação: folga para o cálculo do outro terminar.
      { maxWait: 10_000, timeout: 30_000 },
    );
  } catch (err) {
    if (isUniqueViolation(err)) throw ALREADY_OFFICIAL();
    throw err;
  }

  opts.live?.publishOfficial(eventId, info.category.categoryId, day, frozenHeatIds);
  return revisionDto(db, id);
}

/**
 * Oficializa um dia de Enduro. Não há bateria para travar: o lock de aviso é o mesmo da gravação de tempos
 * (`saveEnduroTimes`), então gravar e oficializar da mesma categoria/dia passam um de cada vez. O corte
 * (`eventCount`, `lastEventReceivedAt`) conta os registros de tempo do dia.
 */
async function officializeEnduro(
  db: PrismaClient,
  info: CategoryInfo,
  eventId: string,
  day: string,
  userId: string,
  opts: OfficialOptions,
): Promise<OfficialRevisionDto> {
  const { eventCategoryId } = info.category;
  let id: string;
  try {
    id = await db.$transaction(
      async (tx) => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`enduro:${eventCategoryId}:${day}`}))`;
        const latest = await tx.officialResult.findFirst({ where: { eventCategoryId, day }, orderBy: { revision: 'desc' }, select: { revision: true, reopenedAt: true } });
        if (latest && latest.reopenedAt === null) throw ALREADY_OFFICIAL();
        const snapshot = await buildEnduroSnapshot(tx, eventId, eventCategoryId, day);
        // O snapshot lista todo inscrito confirmado; "pronto" é haver ao menos um tempo vigente no dia.
        if ((await currentEnduroTimes(tx, eventCategoryId, day)).size === 0) throw new AppError(409, 'CATEGORY_DAY_NOT_READY', 'Digite ao menos um tempo neste dia antes de oficializar.');
        const { eventCount, lastEventReceivedAt } = await enduroStamps(tx, eventCategoryId, day);
        const revision = (latest?.revision ?? 0) + 1;
        const row = await tx.officialResult.create({
          data: {
            eventId,
            eventCategoryId,
            day,
            revision,
            officializedAt: opts.now,
            officializedById: userId,
            lastEventReceivedAt,
            eventCount,
            snapshot: snapshot as unknown as Prisma.InputJsonValue,
          },
          select: { id: true },
        });
        await tx.auditLog.create({
          data: {
            entityType: 'official_result',
            entityId: row.id,
            action: 'official.publish',
            after: { eventCategoryId, day, revision, eventCount, lastEventReceivedAt: lastEventReceivedAt?.toISOString() ?? null },
            userId,
          },
        });
        return row.id;
      },
      { maxWait: 10_000, timeout: 30_000 },
    );
  } catch (err) {
    if (isUniqueViolation(err)) throw ALREADY_OFFICIAL();
    throw err;
  }
  opts.live?.publishOfficial(eventId, info.category.categoryId, day, []);
  return revisionDto(db, id);
}

const reopenBodySchema = z.object({ reason: reopenReasonSchema });

/**
 * Reabre a revisão vigente (com motivo de 10 a 500 caracteres): preenche os campos de reabertura uma única
 * vez. Só a revisão não reaberta é a vigente (oficializar exige a anterior reaberta), então o `updateMany`
 * com `reopenedAt: null` também resolve dois cliques ao mesmo tempo: o segundo recebe 409.
 */
export async function reopen(
  db: PrismaClient,
  eventId: string,
  officialResultId: string,
  userId: string,
  body: unknown,
  opts: OfficialOptions,
): Promise<OfficialRevisionDto> {
  const { reason } = parseCorrectionBody(reopenBodySchema, body);
  const current = await db.officialResult.findFirst({
    where: { id: officialResultId, eventId },
    select: { revision: true, day: true, snapshot: true, eventCategory: { select: { categoryId: true } } },
  });
  if (!current) throw OFFICIAL_NOT_FOUND();

  await db.$transaction(async (tx) => {
    const { count } = await tx.officialResult.updateMany({
      where: { id: officialResultId, reopenedAt: null },
      data: { reopenedAt: opts.now, reopenedById: userId, reopenReason: reason },
    });
    if (count === 0) throw NOT_OFFICIAL();
    await tx.auditLog.create({
      data: {
        entityType: 'official_result',
        entityId: officialResultId,
        action: 'official.reopen',
        reason,
        before: { revision: current.revision, reopenedAt: null },
        after: { revision: current.revision, reopenedAt: opts.now.toISOString() },
        userId,
      },
    });
  });

  const frozen = current.snapshot as unknown as OfficialSnapshot | EnduroOfficialSnapshot;
  // O Enduro não tem bateria: nada de bateria do ao vivo para atualizar.
  const frozenHeatIds = isEnduroSnapshot(frozen) ? [] : frozen.heats.map((h) => h.heatId);
  opts.live?.publishOfficial(eventId, current.eventCategory.categoryId, current.day, frozenHeatIds);
  return revisionDto(db, officialResultId);
}
