import type { Prisma, PrismaClient } from '@mxpro/db';
import { TIMING_BATCH_MAX, type TimingEventDto, type TimingRejectCode, type TimingSyncResponse, type TimingWarning, timingEventSchema } from '@mxpro/shared';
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

export async function ingestTimingBatch(db: PrismaClient, heatId: string, userId: string, body: unknown, now: Date): Promise<TimingSyncResponse> {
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
      if (!parsed.success) rejected.push({ id, code: 'INVALID' });
      else fresh.push(parsed.data);
    });

    // 3) Regras que dependem da bateria e do usuário.
    const claimedRegistrations = [...new Set(fresh.flatMap((e) => (e.registrationId ? [e.registrationId] : [])))];
    // Qualquer status: cancelar a inscrição depois não pode fazer a pista perder o lançamento.
    const inHeat = new Set(
      (await tx.registration.findMany({ where: { id: { in: claimedRegistrations }, eventCategoryId: { in: eventCategoryIds } }, select: { id: true } })).map((r) => r.id),
    );

    const toInsert: TimingEventDto[] = [];
    for (const e of fresh) {
      const code = rejectionOf(e, heatId, userId, inHeat);
      if (code) rejected.push({ id: e.id, code });
      else toInsert.push(e);
    }

    // 4) Piloto "fora da lista": resolve pelo nº de largada, só se houver exatamente um confirmado.
    const raceNumbers = [...new Set(toInsert.flatMap((e) => (e.registrationId === null && e.payload.raceNumber ? [e.payload.raceNumber] : [])))];
    const byNumber = new Map<string, string[]>();
    if (raceNumbers.length > 0) {
      const regs = await tx.registration.findMany({
        where: { status: 'CONFIRMED', raceNumber: { in: raceNumbers }, eventCategoryId: { in: eventCategoryIds } },
        select: { id: true, raceNumber: true },
      });
      for (const r of regs) byNumber.set(r.raceNumber, [...(byNumber.get(r.raceNumber) ?? []), r.id]);
    }

    const rows: Prisma.TimingEventCreateManyInput[] = toInsert.map((e) => {
      const matches = e.registrationId === null && e.payload.raceNumber ? byNumber.get(e.payload.raceNumber) : undefined;
      return {
        id: e.id,
        heatId,
        registrationId: e.registrationId ?? (matches?.length === 1 ? matches[0]! : null),
        type: e.type,
        deviceTimestamp: new Date(e.deviceTimestamp),
        serverReceivedAt: now,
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
