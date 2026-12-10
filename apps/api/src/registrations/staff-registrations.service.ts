import { Prisma, type PrismaClient } from '@mxpro/db';
import {
  type SessionUser,
  type StaffRegistrationDto,
  changeRaceNumberSchema,
  updateInspectionSchema,
} from '@mxpro/shared';
import { AppError } from '../errors.ts';
import { editableEvent, existingEvent, fieldError } from '../events/event-guard.ts';
import { MANUAL_PIX_PROVIDER } from '../payments/pix.service.ts';
import { expireStaleHolds, lockCategory, mapUniqueError } from './registrations.service.ts';

/**
 * Lista de inscritos, check-in/vistoria e troca de nº de largada (secretaria e organizador),
 * docs/arquitetura.md §4.2 e ADR 0004.
 */

const staffInclude = {
  pilot: { select: { id: true, name: true, email: true, whatsapp: true } },
  eventCategory: { select: { id: true, category: { select: { name: true } } } },
  inspectedBy: { select: { id: true, name: true } },
  // Recebidos (saldo) e o Pix da diferença em aberto.
  payments: {
    where: { status: { in: ['PAID', 'PENDING'] } },
    select: { id: true, status: true, purpose: true, amountCents: true, feeCents: true, pixCopyPaste: true, expiresAt: true },
    orderBy: { createdAt: 'asc' },
  },
} satisfies Prisma.RegistrationInclude;
type StaffRow = Prisma.RegistrationGetPayload<{ include: typeof staffInclude }>;

export function toStaffDto(r: StaffRow): StaffRegistrationDto {
  const paid = r.payments.filter((p) => p.status === 'PAID');
  // A taxa do Mercado Pago repassada ao piloto não é da inscrição: fica fora do saldo.
  const paidCents = paid.reduce((sum, p) => sum + p.amountCents - p.feeCents, 0);
  const differencePix = r.payments.find((p) => p.status === 'PENDING' && p.purpose === 'CATEGORY_DIFFERENCE');
  return {
    id: r.id,
    raceNumber: r.raceNumber,
    pilot: { id: r.pilot.id, name: r.pilot.name, email: r.pilot.email },
    source: r.source,
    category: { id: r.eventCategory.id, name: r.eventCategory.category.name },
    bike: r.bike,
    team: r.team,
    whatsapp: r.pilot.whatsapp,
    status: r.status,
    paymentReceived: paid.length > 0,
    holdExpiresAt: r.holdExpiresAt?.toISOString() ?? null,
    inspectionStatus: r.inspectionStatus,
    inspectedAt: r.inspectedAt?.toISOString() ?? null,
    inspectedBy: r.inspectedBy,
    createdAt: r.createdAt.toISOString(),
    entryFeeCents: r.entryFeeCents,
    balanceCents: r.status === 'CONFIRMED' ? balanceCents(r.entryFeeCents, paidCents, r.refundedCents) : null,
    differencePix: differencePix
      ? { paymentId: differencePix.id, amountCents: differencePix.amountCents, feeCents: differencePix.feeCents, pixCopyPaste: differencePix.pixCopyPaste, expiresAt: differencePix.expiresAt.toISOString() }
      : null,
  };
}

/** Saldo da inscrição: positivo = falta pagar; negativo = devolver ao piloto (troca de categoria). */
export const balanceCents = (entryFeeCents: number, paidCents: number, refundedCents: number): number => entryFeeCents - paidCents + refundedCents;

/** Ordem da lista: por nº de largada como número ("5" antes de "27"), depois o texto ("05" e "5"). */
const byRaceNumber = (a: StaffRegistrationDto, b: StaffRegistrationDto) =>
  Number(a.raceNumber) - Number(b.raceNumber) || a.raceNumber.localeCompare(b.raceNumber) || a.pilot.name.localeCompare(b.pilot.name, 'pt-BR');

/**
 * Inscritos do evento. Reservas vencidas SEM pagamento ficam de fora (são só tentativas que não
 * pagaram); "pago sem vaga" (vencida COM pagamento) aparece, para a secretaria resolver. Vencidas
 * com cobrança de Pix manual também aparecem: o QR é estático e continua pagável depois das 48 h,
 * então a secretaria precisa achar a inscrição para dar baixa no comprovante que chegar atrasado.
 */
export async function listEventRegistrations(db: PrismaClient, eventId: string, now: Date): Promise<StaffRegistrationDto[]> {
  await existingEvent(db, eventId);
  await db.$transaction((tx) => expireStaleHolds(tx, { eventId }, now));
  const rows = await db.registration.findMany({
    where: {
      eventId,
      OR: [
        { status: { in: ['PENDING_PAYMENT', 'CONFIRMED', 'CANCELED'] } },
        { status: 'EXPIRED', payments: { some: { OR: [{ status: 'PAID' }, { provider: MANUAL_PIX_PROVIDER }] } } },
      ],
    },
    include: staffInclude,
  });
  return rows.map(toStaffDto).sort(byRaceNumber);
}

export async function findInEvent(db: PrismaClient | Prisma.TransactionClient, eventId: string, id: string) {
  const reg = await db.registration.findFirst({ where: { id, eventId }, include: staffInclude });
  if (!reg) throw new AppError(404, 'REGISTRATION_NOT_FOUND', 'Inscrição não encontrada neste evento.');
  return reg;
}

/** Vistoria (check-in): só de inscrição confirmada (paga). Registra quem e quando. */
export async function setInspection(
  db: PrismaClient,
  eventId: string,
  id: string,
  body: unknown,
  user: SessionUser,
  now: Date,
): Promise<StaffRegistrationDto> {
  const { status } = updateInspectionSchema.parse(body);
  await editableEvent(db, eventId);
  const reg = await findInEvent(db, eventId, id);
  if (reg.status !== 'CONFIRMED') {
    throw new AppError(409, 'REGISTRATION_NOT_CONFIRMED', 'A vistoria é feita só em inscrições confirmadas (pagas).');
  }
  const updated = await db.registration.update({
    where: { id },
    data: {
      inspectionStatus: status,
      inspectedAt: status === 'PENDING' ? null : now,
      inspectedById: status === 'PENDING' ? null : user.id,
    },
    include: staffInclude,
  });
  return toStaffDto(updated);
}

/**
 * Troca do nº de largada pela equipe (ADR 0004: o piloto escolhe, a secretaria ajusta). Mesma
 * trava da inscrição (o nº pode repetir na categoria); a troca fica na auditoria com motivo, antes e depois.
 */
export async function changeRaceNumber(
  db: PrismaClient,
  eventId: string,
  id: string,
  body: unknown,
  user: SessionUser,
  now: Date,
): Promise<StaffRegistrationDto> {
  const { raceNumber, reason } = changeRaceNumberSchema.parse(body);
  await editableEvent(db, eventId);
  const reg = await findInEvent(db, eventId, id);
  if (reg.status !== 'PENDING_PAYMENT' && reg.status !== 'CONFIRMED') {
    throw new AppError(409, 'REGISTRATION_NOT_ACTIVE', 'Só dá para trocar o número de inscrições ativas (confirmadas ou aguardando pagamento).');
  }
  if (reg.raceNumber === raceNumber) throw fieldError('raceNumber', `O número ${raceNumber} já é o desta inscrição.`);

  try {
    await db.$transaction(async (tx) => {
      // O nº pode repetir na categoria (pilotos diferentes): não há checagem de número em uso.
      await lockCategory(tx, reg.eventCategoryId);
      await tx.registration.update({ where: { id }, data: { raceNumber } });
      await tx.auditLog.create({
        data: {
          entityType: 'registration',
          entityId: id,
          action: 'race_number.change',
          before: { raceNumber: reg.raceNumber },
          after: { raceNumber },
          reason,
          userId: user.id,
          createdAt: now,
        },
      });
    });
  } catch (err) {
    if (err instanceof AppError) throw err;
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') mapUniqueError(err);
    throw err;
  }
  return toStaffDto(await findInEvent(db, eventId, id));
}
