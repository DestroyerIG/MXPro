import { randomUUID } from 'node:crypto';
import type { PrismaClient } from '@mxpro/db';
import { type TimingEventDto, discardBodySchema, dsqBodySchema, linkBodySchema, penaltyBodySchema, undoBodySchema } from '@mxpro/shared';
import type { z } from 'zod';
import { AppError } from '../errors.ts';
import { heatDayKey } from '../live/live-day.service.ts';
import { type LiveLogger, type ResolvedHeat, resolveHeat } from '../live/live-heat.service.ts';
import { ingestTimingBatch } from '../timing/timing-events.service.ts';
import { isCategoryDayOfficial, undoableEvents } from './category-day.service.ts';

/**
 * Correções do organizador depois da bateria (spec §5.2 e §5.3): penalidade, desclassificação, desfazer,
 * vincular e descartar passagens "fora da lista". Nada é editado: cada ação vira um `TimingEvent` novo
 * (append-only) que entra pelo MESMO serviço da pista, como `PANEL`, e fica na auditoria com o motivo e o
 * resultado do piloto antes e depois.
 */

export interface CorrectionContext {
  db: PrismaClient;
  eventId: string;
  heatId: string;
  userId: string;
  /** Relógio da API (`app.now`): carimba o lançamento e a ingestão. */
  clock: () => Date;
  log?: LiveLogger;
}

/** Resultado do piloto gravado no `before`/`after` da auditoria (nulos quando ele não tem linha na bateria). */
interface PilotSnapshot {
  registrationId: string;
  position: number | null;
  totalTimeMs: number | null;
  status: string | null;
  penaltyMs: number;
  laps: number;
}

const REASON_REQUIRED = () => new AppError(422, 'REASON_REQUIRED', 'Informe o motivo.');
const NOT_IN_HEAT = () => new AppError(422, 'REGISTRATION_NOT_IN_HEAT', 'Essa inscrição não é de uma categoria desta bateria.');
const NOTHING_TO_LINK = () => new AppError(422, 'NOTHING_TO_LINK', 'Não há passagens não identificadas com esse número.');
const OFFICIAL = () => new AppError(409, 'CATEGORY_DAY_OFFICIAL', 'Esta categoria já foi oficializada neste dia. Reabra para corrigir.');

/**
 * Valida o corpo. Motivo ausente, em branco ou curto vira 422 `REASON_REQUIRED` (a mensagem padrão do Zod não
 * diz o que fazer); motivo longo demais e os outros campos seguem o 400 de validação de sempre.
 */
export function parseCorrectionBody<S extends z.ZodType>(schema: S, body: unknown): z.infer<S> {
  const parsed = schema.safeParse(body ?? {});
  if (parsed.success) return parsed.data;
  const reasonIssue = parsed.error.issues.find((i) => i.path[0] === 'reason');
  if (reasonIssue && reasonIssue.code !== 'too_big') throw REASON_REQUIRED();
  throw parsed.error;
}

/** Bateria resolvida (aceita evento em rascunho) que pertence ao evento da URL; senão 404. */
async function loadHeat(ctx: CorrectionContext): Promise<ResolvedHeat> {
  const resolved = await resolveHeat(ctx.db, ctx.heatId, ctx.log, { includeNonPublic: true });
  if (!resolved || resolved.heat.eventId !== ctx.eventId) throw new AppError(404, 'HEAT_NOT_FOUND', 'Bateria não encontrada.');
  return resolved;
}

function snapshot(resolved: ResolvedHeat, registrationId: string): PilotSnapshot {
  for (const c of resolved.categories) {
    const row = c.result?.categories[0]?.rows.find((r) => r.registrationId === registrationId);
    if (row) return { registrationId, position: row.position, totalTimeMs: row.totalTimeMs, status: row.status, penaltyMs: row.penaltyMs, laps: row.laps };
  }
  return { registrationId, position: null, totalTimeMs: null, status: null, penaltyMs: 0, laps: 0 };
}

/** Categoria do evento da inscrição, que precisa ser uma categoria da bateria (422 se não for). */
async function categoryInHeat(ctx: CorrectionContext, resolved: ResolvedHeat, registrationId: string): Promise<string> {
  const reg = await ctx.db.registration.findFirst({
    where: { id: registrationId, eventCategoryId: { in: resolved.categories.map((c) => c.eventCategoryId) } },
    select: { eventCategoryId: true },
  });
  if (!reg) throw NOT_IN_HEAT();
  return reg.eventCategoryId;
}

/** 409 se alguma das categorias afetadas já está oficializada no dia da bateria. */
async function assertNotOfficial(ctx: CorrectionContext, resolved: ResolvedHeat, eventCategoryIds: string[]): Promise<void> {
  const day = heatDayKey(resolved);
  if (day === null) return; // sem dia não há oficialização possível
  for (const ecId of eventCategoryIds) if (await isCategoryDayOfficial(ctx.db, ecId, day)) throw OFFICIAL();
}

type NewEvent = Pick<TimingEventDto, 'type' | 'registrationId' | 'payload'>;

/** Grava pela ingestão da pista (`PANEL`: só o painel lança `LINK`). Devolve os ids aceitos. */
async function ingest(ctx: CorrectionContext, events: NewEvent[]): Promise<string[]> {
  const deviceTimestamp = ctx.clock().getTime();
  const full: TimingEventDto[] = events.map((e) => ({
    id: randomUUID(),
    heatId: ctx.heatId,
    deviceTimestamp,
    source: 'MANUAL',
    deviceId: 'painel',
    createdById: ctx.userId,
    ...e,
  }));
  const result = await ingestTimingBatch(ctx.db, ctx.heatId, ctx.userId, { events: full }, ctx.clock, 'PANEL');
  if (result.rejected.length > 0) {
    // Já validamos tudo antes; se a ingestão ainda recusou, algo mudou no meio (ex.: inscrição trocada de categoria).
    ctx.log?.error({ heatId: ctx.heatId, rejected: result.rejected }, 'resultados: correção recusada pela ingestão');
    throw new AppError(409, 'CORRECTION_REJECTED', 'A correção não foi aceita. Recarregue a tela e tente de novo.');
  }
  return result.accepted;
}

async function audit(ctx: CorrectionContext, action: string, entityId: string, reason: string, before: object | null, after: object | null) {
  await ctx.db.auditLog.create({ data: { entityType: 'timing_event', entityId, action, reason, before: before ?? undefined, after: after ?? undefined, userId: ctx.userId } });
}

interface AuditEntry {
  action: string;
  reason: string;
  before: object | null;
  /** O "depois": em geral relê a bateria, por isso roda só depois do commit. */
  after: () => Promise<object | null>;
}

/**
 * Passos depois do commit do evento: o "depois" e a auditoria. O evento gravado já é a fonte da verdade (autor,
 * horário e motivo), então uma falha aqui não pode virar 500: o organizador tentaria de novo e gravaria OUTRA
 * correção. Se falhar, a auditoria é gravada sem o "depois" (`{ auditError: true }`); se nem isso der, fica no log.
 */
async function afterCommit(ctx: CorrectionContext, accepted: string[], entry: AuditEntry): Promise<string[]> {
  const entityId = accepted[0]!;
  try {
    await audit(ctx, entry.action, entityId, entry.reason, entry.before, await entry.after());
  } catch (err) {
    ctx.log?.error({ err, heatId: ctx.heatId, accepted }, 'resultados: falha ao auditar a correção; gravando sem o resultado depois');
    try {
      await audit(ctx, entry.action, entityId, entry.reason, entry.before, { auditError: true });
    } catch (fallbackErr) {
      ctx.log?.error({ err: fallbackErr, heatId: ctx.heatId, accepted }, 'resultados: correção gravada sem auditoria');
    }
  }
  return accepted;
}

/** Penalidade ou desclassificação de um piloto da bateria. */
async function pilotCorrection(ctx: CorrectionContext, registrationId: string, reason: string, event: NewEvent, action: string): Promise<string[]> {
  const resolved = await loadHeat(ctx);
  const ecId = await categoryInHeat(ctx, resolved, registrationId);
  await assertNotOfficial(ctx, resolved, [ecId]);
  const before = snapshot(resolved, registrationId);
  const accepted = await ingest(ctx, [event]);
  return afterCommit(ctx, accepted, { action, reason, before, after: async () => snapshot(await loadHeat(ctx), registrationId) });
}

export async function addPenalty(ctx: CorrectionContext, body: unknown): Promise<string[]> {
  const { registrationId, penaltyMs, reason } = parseCorrectionBody(penaltyBodySchema, body);
  return pilotCorrection(ctx, registrationId, reason, { type: 'PENALTY', registrationId, payload: { penaltyMs, reason } }, 'correction.penalty');
}

export async function disqualify(ctx: CorrectionContext, body: unknown): Promise<string[]> {
  const { registrationId, reason } = parseCorrectionBody(dsqBodySchema, body);
  return pilotCorrection(ctx, registrationId, reason, { type: 'DSQ', registrationId, payload: { reason } }, 'correction.dsq');
}

/**
 * Desfaz um lançamento efetivo da bateria (passagem, penalidade, DSQ ou vínculo). A categoria afetada é a do
 * piloto do lançamento (já com o vínculo aplicado); sem piloto, vale qualquer categoria da bateria.
 */
export async function undoEvent(ctx: CorrectionContext, body: unknown): Promise<string[]> {
  const { eventId, reason } = parseCorrectionBody(undoBodySchema, body);
  const resolved = await loadHeat(ctx);
  const target = (await undoableEvents(ctx.db, [ctx.heatId])).find((e) => e.id === eventId);
  if (!target) throw new AppError(404, 'TIMING_EVENT_NOT_FOUND', 'Lançamento não encontrado nesta bateria.');

  const pilot = target.registrationId;
  const affected = pilot ? [await categoryOf(ctx, resolved, pilot)] : resolved.categories.map((c) => c.eventCategoryId);
  await assertNotOfficial(ctx, resolved, affected);

  const before = pilot ? snapshot(resolved, pilot) : null;
  const accepted = await ingest(ctx, [{ type: 'UNDO', registrationId: null, payload: { undoneEventId: eventId, reason } }]);
  return afterCommit(ctx, accepted, {
    action: 'correction.undo',
    reason,
    before: { ...before, undoneEventId: eventId, type: target.type },
    after: async () => (pilot ? snapshot(await loadHeat(ctx), pilot) : null),
  });
}

/** Categoria de uma inscrição que já tem lançamento na bateria (pelo mapa resolvido ou, se faltar, pelo banco). */
async function categoryOf(ctx: CorrectionContext, resolved: ResolvedHeat, registrationId: string): Promise<string> {
  const known = resolved.people.get(registrationId)?.eventCategoryId;
  if (known) return known;
  const reg = await ctx.db.registration.findUnique({ where: { id: registrationId }, select: { eventCategoryId: true } });
  return reg?.eventCategoryId ?? resolved.categories[0]!.eventCategoryId;
}

/** Grupo de lançamentos efetivos ainda não identificados com aquele nº nesta bateria (422 se não houver). */
function unresolvedGroup(resolved: ResolvedHeat, raceNumber: string) {
  const group = resolved.unresolved.find((g) => g.raceNumber === raceNumber);
  if (!group) throw NOTHING_TO_LINK();
  return group;
}

/**
 * Vincula TODOS os lançamentos não identificados de um nº na bateria a uma inscrição, num único `LINK`. Só
 * cita os não identificados efetivos: o motor deixaria um `LINK` reatribuir qualquer evento, então o
 * serviço é a proteção.
 */
export async function linkUnidentified(ctx: CorrectionContext, body: unknown): Promise<string[]> {
  const { raceNumber, registrationId, reason } = parseCorrectionBody(linkBodySchema, body);
  const resolved = await loadHeat(ctx);
  const ecId = await categoryInHeat(ctx, resolved, registrationId);
  await assertNotOfficial(ctx, resolved, [ecId]);
  const group = unresolvedGroup(resolved, raceNumber);

  const before = snapshot(resolved, registrationId);
  const accepted = await ingest(ctx, [{ type: 'LINK', registrationId, payload: { linkedEventIds: group.eventIds, reason } }]);
  return afterCommit(ctx, accepted, {
    action: 'unidentified.link',
    reason,
    before: { ...before, raceNumber },
    after: async () => ({ ...snapshot(await loadHeat(ctx), registrationId), linkedEventIds: group.eventIds }),
  });
}

/**
 * Descarta as passagens não identificadas de um nº: um `UNDO` por lançamento, todos com o mesmo motivo. Nunca
 * é bloqueado pela oficialização: não muda o resultado de ninguém, só tira a pendência (spec §5.2).
 */
export async function discardUnidentified(ctx: CorrectionContext, body: unknown): Promise<string[]> {
  const { raceNumber, reason } = parseCorrectionBody(discardBodySchema, body);
  const group = unresolvedGroup(await loadHeat(ctx), raceNumber);
  const accepted = await ingest(
    ctx,
    group.eventIds.map((undoneEventId) => ({ type: 'UNDO', registrationId: null, payload: { undoneEventId, reason } })),
  );
  return afterCommit(ctx, accepted, {
    action: 'unidentified.discard',
    reason,
    before: { raceNumber, eventIds: group.eventIds },
    after: async () => ({ undoEventIds: accepted }),
  });
}
