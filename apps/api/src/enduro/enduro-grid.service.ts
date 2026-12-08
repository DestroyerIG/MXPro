import { randomInt } from 'node:crypto';
import type { Prisma, PrismaClient } from '@mxpro/db';
import { buildGrid, enduroStartTimes, orderByRaceNumber } from '@mxpro/rules-engine';
import {
  appendEnduroGridSchema,
  type EnduroGridMethod,
  type EnduroStartGridDto,
  type EnduroStartMissingDto,
  CONTROL_KEY_PREFIX,
  type SessionUser,
  generateEnduroGridSchema,
} from '@mxpro/shared';
import { AppError } from '../errors.ts';
import { byName, existingEvent } from '../events/event-guard.ts';
import { gridIsCurrent } from '../events/grid.service.ts';
import { isCategoryDayOfficial } from '../results/category-day.service.ts';
import { enduroDays } from './enduro-times.service.ts';
import { utcMsToZonedHHmm, zonedToUtcMs } from './zoned-time.ts';

/**
 * Grid de largada do Enduro por categoria e dia (sem bateria, ADR 0010). Entram os inscritos confirmados;
 * a ordem vem do motor de regras e os horários também (`enduroStartTimes`). Regerar substitui a lista,
 * enquanto nenhum tempo do dia foi digitado.
 */

type Db = PrismaClient | Prisma.TransactionClient;
type EventRow = Awaited<ReturnType<typeof existingEvent>>;

const LOCKED_CONTROLS = 'Já há passagens de CH lançadas neste dia; o grid não pode mais ser gerado de novo.';
const LOCKED_OFFICIAL = 'Este dia já foi oficializado; o grid não pode mais ser gerado de novo.';
const LOCKED_EVENT = 'Evento encerrado ou cancelado não pode ser alterado.';

const confirmedSelect = {
  id: true,
  raceNumber: true,
  team: true,
  inspectionStatus: true,
  createdAt: true,
  pilot: { select: { name: true } },
} satisfies Prisma.RegistrationSelect;

const missingOf = (r: { id: string; raceNumber: string; team: string | null; inspectionStatus: EnduroStartMissingDto['inspectionStatus']; pilot: { name: string } }): EnduroStartMissingDto => ({
  registrationId: r.id,
  raceNumber: r.raceNumber,
  pilotName: r.pilot.name,
  team: r.team,
  inspectionStatus: r.inspectionStatus,
});

/** Categoria Enduro do evento e dia validado (sem exigir regras salvas: o grid não depende delas). */
async function gridContext(db: Db, eventId: string, eventCategoryId: string, day: string) {
  const event = await existingEvent(db as PrismaClient, eventId);
  const ec = await db.eventCategory.findFirst({ where: { id: eventCategoryId, eventId }, select: { id: true, modality: true, category: { select: { name: true } } } });
  if (!ec) throw new AppError(404, 'CATEGORY_NOT_FOUND', 'Categoria não encontrada.');
  if (ec.modality !== 'ENDURO') throw new AppError(409, 'NOT_ENDURO', 'Esta categoria não é de Enduro.');
  const days = enduroDays(event);
  if (!days.includes(day)) throw new AppError(404, 'ENDURO_DAY_NOT_FOUND', 'Este dia não faz parte do evento.');
  return { event, ec, days };
}

/**
 * Há passagem de CH vigente no dia: o último registro de alguma célula (inscrição × CH) tem horário. Só isso trava
 * o grid (o CH é medido a partir da largada); tempo de especial não depende da largada e não trava. Apagar todas as
 * passagens destrava.
 */
async function hasCurrentControlPassage(db: Db, eventCategoryId: string, day: string): Promise<boolean> {
  const rows = await db.enduroStageTime.findMany({
    where: { eventCategoryId, day, specialKey: { startsWith: CONTROL_KEY_PREFIX } },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    select: { registrationId: true, specialKey: true, timeMs: true },
  });
  const current = new Map<string, number | null>();
  for (const r of rows) current.set(`${r.registrationId}|${r.specialKey}`, r.timeMs);
  return [...current.values()].some((v) => v !== null);
}

type Lock = { code: string; message: string };

/**
 * Motivos de não poder mexer no grid agora (null = pode). Gerar de novo trava também com passagem de CH;
 * incluir no fim do grid (piloto atrasado) não, porque não muda a largada de quem já está nele.
 */
async function gridLocks(db: Db, event: EventRow, eventCategoryId: string, day: string): Promise<{ generate: Lock | null; append: Lock | null }> {
  if (event.status === 'CANCELED' || event.status === 'FINISHED') {
    const lock = { code: 'EVENT_LOCKED', message: LOCKED_EVENT };
    return { generate: lock, append: lock };
  }
  const [controls, official] = await Promise.all([
    hasCurrentControlPassage(db, eventCategoryId, day),
    isCategoryDayOfficial(db as PrismaClient, eventCategoryId, day),
  ]);
  const officialLock = official ? { code: 'ENDURO_GRID_LOCKED', message: LOCKED_OFFICIAL } : null;
  return { generate: controls ? { code: 'ENDURO_GRID_LOCKED', message: LOCKED_CONTROLS } : officialLock, append: officialLock };
}

/** Horário (ms) de quem entra depois da posição `lastPosition`, na mesma sequência do grid. */
const startAfter = (list: { firstStartAt: Date; intervalSeconds: number; ridersPerSlot: number }, lastPosition: number): number =>
  enduroStartTimes(list.firstStartAt.getTime(), list.intervalSeconds, list.ridersPerSlot, lastPosition + 1)[lastPosition]!;

const lastPosition = (positions: readonly { position: number }[]): number => positions.reduce((max, p) => Math.max(max, p.position), 0);

async function toDto(db: Db, eventId: string, eventCategoryId: string, day: string): Promise<EnduroStartGridDto> {
  const { event, ec, days } = await gridContext(db, eventId, eventCategoryId, day);
  const [list, confirmed, locks] = await Promise.all([
    db.enduroStartList.findUnique({
      where: { eventCategoryId_day: { eventCategoryId, day: new Date(`${day}T00:00:00Z`) } },
      include: {
        generatedBy: { select: { id: true, name: true } },
        positions: { orderBy: { position: 'asc' }, include: { registration: { select: { status: true, ...confirmedSelect } } } },
      },
    }),
    db.registration.findMany({ where: { eventCategoryId, status: 'CONFIRMED' }, select: confirmedSelect }),
    gridLocks(db, event, eventCategoryId, day),
  ]);
  const inGrid = new Set(list?.positions.map((p) => p.registrationId));
  return {
    eventName: (await db.event.findUniqueOrThrow({ where: { id: eventId }, select: { name: true } })).name,
    categoryName: ec.category.name,
    day,
    days,
    timeZone: event.timeZone,
    generated: list
      ? {
          method: list.method as EnduroGridMethod,
          seed: list.seed,
          firstStart: utcMsToZonedHHmm(list.firstStartAt.getTime(), event.timeZone),
          intervalSeconds: list.intervalSeconds,
          ridersPerSlot: list.ridersPerSlot,
          generatedAt: list.generatedAt.toISOString(),
          generatedBy: list.generatedBy,
        }
      : null,
    positions: (list?.positions ?? []).map((p) => ({
      position: p.position,
      startAt: p.startAt.toISOString(),
      ...missingOf(p.registration),
      active: p.registration.status === 'CONFIRMED',
    })),
    missing: confirmed.filter((r) => !inGrid.has(r.id)).map(missingOf).sort(byName((r) => r.raceNumber)),
    stale: list !== null && !gridIsCurrent([...inGrid], confirmed.map((r) => r.id)),
    confirmedCount: confirmed.length,
    canGenerate: locks.generate === null,
    lockedReason: locks.generate?.message ?? null,
    canAppend: list !== null && locks.append === null,
    nextStartAt: list ? new Date(startAfter(list, lastPosition(list.positions))).toISOString() : null,
  };
}

export const getEnduroStartGrid = (db: PrismaClient, eventId: string, eventCategoryId: string, day: string): Promise<EnduroStartGridDto> =>
  toDto(db, eventId, eventCategoryId, day);

/** Dados do grid para o PDF (404 `ENDURO_GRID_NOT_GENERATED` se ainda não existe). */
export async function enduroStartGridForPdf(db: PrismaClient, eventId: string, eventCategoryId: string, day: string): Promise<EnduroStartGridDto> {
  const dto = await toDto(db, eventId, eventCategoryId, day);
  if (!dto.generated) throw new AppError(404, 'ENDURO_GRID_NOT_GENERATED', 'O grid de largada ainda não foi gerado para este dia.');
  return dto;
}

/**
 * Gera (ou gera de novo) o grid. `seed` só é passado pelos testes: em uso normal vem de um gerador seguro.
 * Usa o mesmo advisory lock da gravação de tempos, então "gerar" e "digitar" não passam os dois ao mesmo tempo.
 */
export async function generateEnduroStartGrid(
  db: PrismaClient,
  eventId: string,
  eventCategoryId: string,
  day: string,
  body: unknown,
  user: SessionUser,
  now: Date,
  seed: number = randomInt(0, 2 ** 31),
): Promise<EnduroStartGridDto> {
  const params = generateEnduroGridSchema.parse(body);
  await db.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`enduro:${eventCategoryId}:${day}`}))`;
    const { event } = await gridContext(tx, eventId, eventCategoryId, day);
    const locked = (await gridLocks(tx, event, eventCategoryId, day)).generate;
    if (locked) throw new AppError(409, locked.code, locked.message);

    const confirmed = await tx.registration.findMany({ where: { eventCategoryId, status: 'CONFIRMED' }, select: confirmedSelect });
    if (confirmed.length === 0) throw new AppError(409, 'ENDURO_GRID_EMPTY', 'Não há inscritos confirmados nesta categoria.');

    const order =
      params.method === 'RACE_NUMBER'
        ? orderByRaceNumber(confirmed.map((r) => ({ registrationId: r.id, raceNumber: r.raceNumber })))
        : buildGrid(
            params.method,
            confirmed.map((r) => ({ registrationId: r.id, registeredAtMs: r.createdAt.getTime() })),
            seed,
          );
    const usedSeed = params.method === 'GRID_DRAW' ? seed : null;
    const firstStartMs = zonedToUtcMs(day, params.firstStart, event.timeZone);
    const times = enduroStartTimes(firstStartMs, params.intervalSeconds, params.ridersPerSlot, order.length);
    const dayDate = new Date(`${day}T00:00:00Z`);

    const previous = await tx.enduroStartList.findUnique({
      where: { eventCategoryId_day: { eventCategoryId, day: dayDate } },
      include: { positions: { orderBy: { position: 'asc' }, select: { registrationId: true } } },
    });
    // Regerar substitui a lista (não é evento de tempo): apaga a anterior e grava a nova, com trilha na auditoria.
    if (previous) await tx.enduroStartList.delete({ where: { id: previous.id } });
    const list = await tx.enduroStartList.create({
      data: {
        eventCategoryId,
        day: dayDate,
        method: params.method,
        seed: usedSeed,
        firstStartAt: new Date(firstStartMs),
        intervalSeconds: params.intervalSeconds,
        ridersPerSlot: params.ridersPerSlot,
        generatedAt: now,
        generatedById: user.id,
        positions: { create: order.map((registrationId, i) => ({ registrationId, position: i + 1, startAt: new Date(times[i]!) })) },
      },
      select: { id: true },
    });
    await tx.auditLog.create({
      data: {
        entityType: 'enduro_start_list',
        entityId: list.id,
        action: 'enduro_grid.generate',
        before: previous
          ? {
              method: previous.method,
              seed: previous.seed,
              firstStartAt: previous.firstStartAt.toISOString(),
              intervalSeconds: previous.intervalSeconds,
              ridersPerSlot: previous.ridersPerSlot,
              registrationIds: previous.positions.map((p) => p.registrationId),
            }
          : undefined,
        after: {
          eventCategoryId,
          day,
          method: params.method,
          seed: usedSeed,
          firstStartAt: new Date(firstStartMs).toISOString(),
          intervalSeconds: params.intervalSeconds,
          ridersPerSlot: params.ridersPerSlot,
          registrationIds: order,
        },
        userId: user.id,
        createdAt: now,
      },
    });
  });
  return toDto(db, eventId, eventCategoryId, day);
}

/**
 * Inclui um piloto confirmado (que ficou fora do grid) na última posição: o costume do enduro é quem chega
 * atrasado largar por último. O horário continua a sequência do grid (mesmo intervalo e pilotos por horário).
 * Vale com passagem de CH lançada; não vale com o dia oficializado nem com o evento encerrado/cancelado.
 * Roda sob o mesmo advisory lock de gerar e digitar tempos: dois "incluir" ao mesmo tempo ganham posições distintas.
 */
export async function appendToEnduroStartGrid(
  db: PrismaClient,
  eventId: string,
  eventCategoryId: string,
  day: string,
  body: unknown,
  user: SessionUser,
  now: Date,
): Promise<EnduroStartGridDto> {
  const { registrationId } = appendEnduroGridSchema.parse(body);
  await db.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`enduro:${eventCategoryId}:${day}`}))`;
    const { event } = await gridContext(tx, eventId, eventCategoryId, day);
    const locked = (await gridLocks(tx, event, eventCategoryId, day)).append;
    if (locked) throw new AppError(409, locked.code, locked.message);

    // Lido dentro da transação e depois do lock: a maior posição é a de agora, não a de antes de esperar.
    const list = await tx.enduroStartList.findUnique({
      where: { eventCategoryId_day: { eventCategoryId, day: new Date(`${day}T00:00:00Z`) } },
      include: { positions: { select: { registrationId: true, position: true } } },
    });
    if (!list) throw new AppError(409, 'ENDURO_GRID_NOT_GENERATED', 'Gere o grid antes de incluir pilotos.');
    if (list.positions.some((p) => p.registrationId === registrationId)) throw new AppError(409, 'ALREADY_IN_GRID', 'Este piloto já está no grid.');
    const registration = await tx.registration.findFirst({ where: { id: registrationId, eventCategoryId, status: 'CONFIRMED' }, select: { id: true } });
    if (!registration) throw new AppError(409, 'REGISTRATION_NOT_CONFIRMED', 'Só piloto com inscrição confirmada entra no grid.');

    const last = lastPosition(list.positions);
    const position = last + 1;
    const startAt = new Date(startAfter(list, last));
    await tx.enduroStartPosition.create({ data: { listId: list.id, registrationId, position, startAt } });
    await tx.auditLog.create({
      data: {
        entityType: 'enduro_start_list',
        entityId: list.id,
        action: 'enduro.grid.append',
        after: { eventCategoryId, day, registrationId, position, startAt: startAt.toISOString() },
        userId: user.id,
        createdAt: now,
      },
    });
  });
  return toDto(db, eventId, eventCategoryId, day);
}
