import type { Prisma, PrismaClient } from '@mxpro/db';
import { TIMING_BATCH_MAX, sameRaceNumber, type TimingEventDto, type TimingEventsPage, type TimingRejectCode, type TimingSyncResponse, type TimingWarning, timingEventSchema } from '@mxpro/shared';
import { z } from 'zod';
import { AppError } from '../errors.ts';
import { applyHeatStatus } from './heat-status.ts';

/**
 * Recebe os lançamentos do tablet (spec §5.1 e §5.3). Regra de ouro: nunca perder nem duplicar.
 * - A chave de idempotência é o `id` gerado no cliente; reenviar o mesmo lote é seguro.
 * - Evento "atrasado" ou de bateria cancelada é guardado mesmo assim; o servidor só recusa o que é
 *   impossível de interpretar (outra bateria, outro usuário, piloto que não corre nesta bateria).
 */

const envelopeSchema = z.object({ events: z.array(z.unknown()).min(1).max(TIMING_BATCH_MAX, `Envie no máximo ${TIMING_BATCH_MAX} eventos por lote.`) });
const idSchema = z.uuid();

const CANCELED_WARNING: TimingWarning = {
  code: 'HEAT_CANCELED',
  message: 'Bateria ou evento cancelado: os lançamentos foram guardados mesmo assim.',
};

/**
 * `origin` diz de onde vem o lote: a pista (tablet, padrão) ou o painel do organizador. Só o painel
 * pode lançar `LINK` (vínculo de passagem fora da lista); o cronometrista nunca.
 */
export type TimingOrigin = 'TRACK' | 'PANEL';

export async function ingestTimingBatch(
  db: PrismaClient,
  heatId: string,
  userId: string,
  body: unknown,
  clock: () => Date,
  origin: TimingOrigin = 'TRACK',
): Promise<TimingSyncResponse> {
  // 1) Envelope: lote malformado inteiro é 400 (o tablet não tem como "consertar" só uma parte).
  const { events: rawEvents } = envelopeSchema.parse(body);
  // Item sem id uuid não dá para responder por id: derruba o lote todo.
  const ids = rawEvents.map((raw) => {
    const id = idSchema.safeParse((raw as { id?: unknown } | null)?.id);
    if (!id.success) {
      throw new AppError(400, 'VALIDATION_ERROR', 'Dados inválidos. Confira os campos destacados.', [{ field: 'events', message: 'Evento sem identificador válido.' }]);
    }
    return id.data;
  });

  return db.$transaction(async (tx) => {
    // Trava a bateria: lotes de dois tablets na mesma bateria passam um de cada vez, senão cada um
    // calcularia o status sem ver o evento do outro e o último a gravar poderia deixar um status velho.
    await tx.$queryRaw`SELECT id FROM heats WHERE id = ${heatId}::uuid FOR UPDATE`;
    const heat = await tx.heat.findUnique({
      where: { id: heatId },
      select: { status: true, event: { select: { status: true } }, categories: { select: { eventCategoryId: true } } },
    });
    if (!heat) throw new AppError(404, 'HEAT_NOT_FOUND', 'Bateria não encontrada.');
    // O relógio só é lido DEPOIS da trava: quem esperou na fila não grava um carimbo mais antigo que o de um
    // lote já confirmado (o cursor de leitura anda por `serverReceivedAt` e pularia o evento para sempre).
    // O +1 ms garante carimbo estritamente crescente por bateria mesmo com relógio atrasado/igual.
    const now = clock();
    const last = await tx.timingEvent.aggregate({ where: { heatId }, _max: { serverReceivedAt: true } });
    const stamp = new Date(Math.max(now.getTime(), last._max.serverReceivedAt ? last._max.serverReceivedAt.getTime() + 1 : 0));
    const eventCategoryIds = heat.categories.map((c) => c.eventCategoryId);

    // 2) Ids que o servidor já tem contam como aceitos, sem revalidar (o reenvio de um lote é seguro).
    const existing = new Set((await tx.timingEvent.findMany({ where: { id: { in: ids } }, select: { id: true } })).map((e) => e.id));

    const accepted: string[] = [];
    const rejected: { id: string; code: TimingRejectCode }[] = [];
    const seen = new Set<string>();
    const fresh: TimingEventDto[] = [];
    rawEvents.forEach((raw, i) => {
      const id = ids[i]!;
      if (seen.has(id)) return; // repetido dentro do próprio lote: uma vez só
      seen.add(id);
      if (existing.has(id)) {
        accepted.push(id);
        return;
      }
      const parsed = timingEventSchema.safeParse(raw);
      if (!parsed.success || (parsed.data.type === 'LINK' && origin !== 'PANEL')) rejected.push({ id, code: 'INVALID' });
      else fresh.push(parsed.data);
    });

    // 3) Regras que dependem da bateria e do usuário.
    const claimedRegistrations = [...new Set(fresh.flatMap((e) => (e.registrationId ? [e.registrationId] : [])))];
    // Qualquer status: cancelar a inscrição depois não pode fazer a pista perder o lançamento.
    const inHeat = new Set(
      (await tx.registration.findMany({ where: { id: { in: claimedRegistrations }, eventCategoryId: { in: eventCategoryIds } }, select: { id: true } })).map((r) => r.id),
    );

    // UNDO só desfaz evento DESTA bateria. Alvo ainda desconhecido (outro tablet não sincronizou) passa: o
    // motor ignora UNDO sem alvo; alvo conhecido de outra bateria é impossível de interpretar: INVALID.
    const undoTargets = [...new Set(fresh.flatMap((e) => (e.type === 'UNDO' && e.payload.undoneEventId ? [e.payload.undoneEventId] : [])))];
    const foreignTargets = new Set(
      (await tx.timingEvent.findMany({ where: { id: { in: undoTargets }, heatId: { not: heatId } }, select: { id: true } })).map((t) => t.id),
    );

    // LINK só vincula passagens DESTA bateria (id desconhecido passa: o motor o ignora).
    const linkTargets = [...new Set(fresh.flatMap((e) => (e.type === 'LINK' ? (e.payload.linkedEventIds ?? []) : [])))];
    const foreignLinked = new Set(
      (await tx.timingEvent.findMany({ where: { id: { in: linkTargets }, heatId: { not: heatId } }, select: { id: true } })).map((t) => t.id),
    );

    const toInsert: TimingEventDto[] = [];
    for (const e of fresh) {
      const foreign =
        (e.type === 'UNDO' && foreignTargets.has(e.payload.undoneEventId!)) ||
        (e.type === 'LINK' && e.payload.linkedEventIds!.some((id) => foreignLinked.has(id)));
      const code = foreign ? 'INVALID' : rejectionOf(e, heatId, userId, inHeat);
      if (code) rejected.push({ id: e.id, code });
      else toInsert.push(e);
    }

    // 4) Piloto "fora da lista": resolve pelo nº de largada, só se houver exatamente um confirmado.
    // "5" acha o "05" (sameRaceNumber, a mesma regra do tablet); havendo nº exato, ele vence.
    // Busca os confirmados das categorias da bateria e compara aqui: zeros à esquerda não cabem num `IN`.
    const typedNumbers = [...new Set(toInsert.flatMap((e) => (e.registrationId === null && e.payload.raceNumber ? [e.payload.raceNumber] : [])))];
    const byNumber = new Map<string, string[]>();
    if (typedNumbers.length > 0) {
      const regs = await tx.registration.findMany({
        where: { status: 'CONFIRMED', eventCategoryId: { in: eventCategoryIds } },
        select: { id: true, raceNumber: true },
      });
      for (const typed of typedNumbers) {
        const exact = regs.filter((r) => r.raceNumber === typed);
        byNumber.set(typed, (exact.length > 0 ? exact : regs.filter((r) => sameRaceNumber(r.raceNumber, typed))).map((r) => r.id));
      }
    }

    const rows: Prisma.TimingEventCreateManyInput[] = toInsert.map((e) => {
      const matches = e.registrationId === null && e.payload.raceNumber ? byNumber.get(e.payload.raceNumber) : undefined;
      return {
        id: e.id,
        heatId,
        registrationId: e.registrationId ?? (matches?.length === 1 ? matches[0]! : null),
        type: e.type,
        deviceTimestamp: new Date(e.deviceTimestamp),
        serverReceivedAt: stamp,
        source: e.source,
        deviceId: e.deviceId,
        createdById: e.createdById,
        payload: e.payload,
      };
    });
    // ON CONFLICT DO NOTHING: duas requisições simultâneas com o mesmo id também não duplicam.
    if (rows.length > 0) await tx.timingEvent.createMany({ data: rows, skipDuplicates: true });
    for (const r of rows) accepted.push(r.id as string);

    const warnings: TimingWarning[] = [];
    if (heat.status === 'CANCELED' || heat.event.status === 'CANCELED') warnings.push(CANCELED_WARNING);
    warnings.push(...(await applyHeatStatus(tx, heatId, userId)));

    return { accepted, rejected, warnings, serverNow: now.getTime() };
  });
}

function rejectionOf(e: TimingEventDto, heatId: string, userId: string, inHeat: Set<string>): TimingRejectCode | null {
  if (e.heatId !== heatId) return 'WRONG_HEAT';
  if (e.createdById !== userId) return 'WRONG_USER';
  if (e.registrationId !== null && !inHeat.has(e.registrationId)) return 'NOT_IN_HEAT';
  return null;
}

const PAGE_SIZE = 500;
const CURSOR_ERROR = () => new AppError(400, 'INVALID_CURSOR', 'Cursor inválido. Recarregue os lançamentos da bateria.');

/** Cursor opaco: base64url de "<serverReceivedAtMs>|<id>". Opaco para o cliente poder trocar o formato depois. */
export function encodeCursor(serverReceivedAt: Date, id: string): string {
  return Buffer.from(`${serverReceivedAt.getTime()}|${id}`, 'utf8').toString('base64url');
}

function decodeCursor(cursor: string): { at: Date; id: string } {
  if (!/^[A-Za-z0-9_-]+$/.test(cursor)) throw CURSOR_ERROR();
  const [ms, id, ...rest] = Buffer.from(cursor, 'base64url').toString('utf8').split('|');
  const parsedId = idSchema.safeParse(id);
  if (rest.length > 0 || !ms || !/^\d{1,16}$/.test(ms) || !parsedId.success) throw CURSOR_ERROR();
  const at = new Date(Number(ms));
  if (Number.isNaN(at.getTime())) throw CURSOR_ERROR();
  return { at, id: parsedId.data };
}

/**
 * Leitura incremental para o tablet (e para outros cronometristas da bateria): tudo que chegou depois do cursor,
 * na ordem (serverReceivedAt, id). O desempate por id evita perder eventos gravados no mesmo milissegundo
 * entre duas páginas. Sem cursor, começa do início.
 */
export async function listTimingEventsSince(db: PrismaClient, heatId: string, cursor: string | null, now: Date): Promise<TimingEventsPage> {
  const after = cursor === null ? null : decodeCursor(cursor);
  if (!(await db.heat.findUnique({ where: { id: heatId }, select: { id: true } }))) throw new AppError(404, 'HEAT_NOT_FOUND', 'Bateria não encontrada.');
  const rows = await db.timingEvent.findMany({
    where: {
      heatId,
      ...(after ? { OR: [{ serverReceivedAt: { gt: after.at } }, { serverReceivedAt: after.at, id: { gt: after.id } }] } : {}),
    },
    orderBy: [{ serverReceivedAt: 'asc' }, { id: 'asc' }],
    take: PAGE_SIZE,
  });
  const lastRow = rows.at(-1);
  return {
    events: rows.map((r) => ({
      id: r.id,
      heatId: r.heatId,
      registrationId: r.registrationId,
      type: r.type,
      deviceTimestamp: r.deviceTimestamp.getTime(),
      source: r.source,
      deviceId: r.deviceId,
      createdById: r.createdById,
      payload: r.payload as TimingEventDto['payload'],
      serverReceivedAt: r.serverReceivedAt.getTime(),
    })),
    // Página vazia: nada novo, o cliente mantém o cursor que já tem.
    nextCursor: lastRow ? encodeCursor(lastRow.serverReceivedAt, lastRow.id) : null,
    serverNow: now.getTime(),
  };
}
