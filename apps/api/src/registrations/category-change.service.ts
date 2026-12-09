import { randomUUID } from 'node:crypto';
import { Prisma, type PrismaClient } from '@mxpro/db';
import { type SessionUser, type StaffRegistrationDto, changeCategorySchema, differenceReasonSchema } from '@mxpro/shared';
import { AppError } from '../errors.ts';
import { editableEvent, fieldError } from '../events/event-guard.ts';
import { MANUAL_PIX_PROVIDER, MANUAL_PROVIDER, type PixDeps, createDifferencePixCharge } from '../payments/pix.service.ts';
import { checkSlots, lockCategory } from './registrations.service.ts';
import { balanceCents, findInEvent, toStaffDto } from './staff-registrations.service.ts';

/**
 * Troca de categoria pelo organizador (pedido do contratante, 09/12/2026): o piloto se inscreveu na categoria
 * errada. A inscrição passa a valer o preço da categoria nova; a diferença vira saldo, derivado dos pagamentos:
 * saldo = valor − recebido + devolvido. Positivo: o organizador cobra (Pix da diferença ou baixa manual);
 * negativo: o organizador devolve por fora e registra. Tudo com motivo e auditoria.
 */

const changed = () => new AppError(409, 'PAYMENT_CHANGED', 'O pagamento desta inscrição acabou de mudar. Atualize a página e confira a situação.');
const notConfirmed = () => new AppError(409, 'REGISTRATION_NOT_CONFIRMED', 'A diferença só existe para inscrição confirmada.');

/** Trava a inscrição e lê o saldo atual (com a cobrança da diferença em aberto, se houver). */
async function lockedBalance(tx: Prisma.TransactionClient, id: string) {
  await tx.$executeRaw`SELECT 1 FROM "registrations" WHERE "id" = ${id}::uuid FOR UPDATE`;
  const reg = await tx.registration.findUniqueOrThrow({
    where: { id },
    include: { payments: { where: { status: { in: ['PAID', 'PENDING'] } } } },
  });
  const paid = reg.payments.filter((p) => p.status === 'PAID').reduce((sum, p) => sum + p.amountCents - p.feeCents, 0);
  return {
    reg,
    balance: balanceCents(reg.entryFeeCents, paid, reg.refundedCents),
    open: reg.payments.filter((p) => p.status === 'PENDING'),
  };
}

export async function changeCategory(
  db: PrismaClient,
  eventId: string,
  id: string,
  body: unknown,
  user: SessionUser,
  now: Date,
): Promise<StaffRegistrationDto> {
  const { eventCategoryId, reason } = changeCategorySchema.parse(body);
  await editableEvent(db, eventId);
  const reg = await findInEvent(db, eventId, id);
  if (reg.status !== 'PENDING_PAYMENT' && reg.status !== 'CONFIRMED') {
    throw new AppError(409, 'REGISTRATION_NOT_ACTIVE', 'Só dá para trocar a categoria de inscrições ativas (confirmadas ou aguardando pagamento).');
  }
  if (reg.eventCategoryId === eventCategoryId) throw fieldError('eventCategoryId', 'O piloto já está nesta categoria.');
  const target = await db.eventCategory.findFirst({
    where: { id: eventCategoryId, eventId },
    select: { id: true, maxEntries: true, entryFeeCents: true, category: { select: { name: true } } },
  });
  if (!target) throw fieldError('eventCategoryId', 'Categoria não encontrada neste evento.');
  // Tempo já lançado é da categoria atual: trocar mudaria resultado registrado.
  const [laps, enduro] = await Promise.all([
    db.timingEvent.count({ where: { registrationId: id } }),
    db.enduroStageTime.count({ where: { registrationId: id } }),
  ]);
  if (laps + enduro > 0) {
    throw new AppError(409, 'REGISTRATION_HAS_TIMES', 'Este piloto já tem tempos lançados na categoria atual; trocar mudaria resultados já registrados.');
  }

  try {
    await db.$transaction(async (tx) => {
      // As duas categorias, em ordem fixa: duas trocas em sentidos opostos não se travam.
      for (const categoryId of [reg.eventCategoryId, target.id].sort()) await lockCategory(tx, categoryId);
      const { reg: fresh } = await lockedBalance(tx, id);
      if (fresh.eventCategoryId !== reg.eventCategoryId || (fresh.status !== 'PENDING_PAYMENT' && fresh.status !== 'CONFIRMED')) throw changed();
      try {
        await checkSlots(tx, target, { raceNumber: fresh.raceNumber, pilotId: fresh.pilotId, exceptId: id }, now);
      } catch (err) {
        if (err instanceof AppError && err.code === 'ALREADY_REGISTERED') {
          throw new AppError(409, 'PILOT_ALREADY_REGISTERED', 'O piloto já tem inscrição ativa na categoria escolhida.');
        }
        throw err;
      }
      // Cobrança em aberto tem o valor antigo: sai de "em aberto". Aguardando pagamento, o piloto gera outro Pix
      // (já com o preço novo); se ele ainda pagar o antigo, a inscrição confirma e o saldo mostra o que falta.
      await tx.payment.updateMany({ where: { registrationId: id, status: 'PENDING' }, data: { status: 'EXPIRED' } });
      // A posição no grid era da categoria antiga (o grid da nova fica desatualizado até gerar de novo).
      await tx.gridPosition.deleteMany({ where: { registrationId: id } });
      await tx.enduroStartPosition.deleteMany({ where: { registrationId: id } });
      // Aguardando pagamento numa categoria gratuita: não há o que pagar, confirma (como a inscrição gratuita).
      const confirmFree = fresh.status === 'PENDING_PAYMENT' && target.entryFeeCents === 0;
      await tx.registration.update({
        where: { id },
        data: {
          eventCategoryId: target.id,
          entryFeeCents: target.entryFeeCents,
          ...(confirmFree ? { status: 'CONFIRMED', confirmedAt: now, holdExpiresAt: null } : {}),
        },
      });
      await tx.auditLog.create({
        data: {
          entityType: 'registration',
          entityId: id,
          action: 'registration.category.change',
          before: { eventCategoryId: reg.eventCategoryId, categoryName: reg.eventCategory.category.name, entryFeeCents: fresh.entryFeeCents, status: fresh.status },
          after: { eventCategoryId: target.id, categoryName: target.category.name, entryFeeCents: target.entryFeeCents, status: confirmFree ? 'CONFIRMED' : fresh.status },
          reason,
          userId: user.id,
          createdAt: now,
        },
      });
    });
  } catch (err) {
    // Corrida que passou pelas checagens: o índice do banco (um piloto por categoria) segurou.
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
      throw new AppError(409, 'PILOT_ALREADY_REGISTERED', 'O piloto já tem inscrição ativa na categoria escolhida.');
    }
    throw err;
  }
  return toStaffDto(await findInEvent(db, eventId, id));
}

/**
 * Pix da diferença (categoria nova mais cara), para o organizador mandar ao piloto. Pix ainda válido do mesmo
 * valor é devolvido como está; com valor diferente (o saldo mudou), sai um novo.
 */
export async function createDifferencePix(deps: PixDeps, eventId: string, id: string, user: SessionUser, now: Date): Promise<StaffRegistrationDto> {
  const { db } = deps;
  await editableEvent(db, eventId);
  const reg = await findInEvent(db, eventId, id);
  if (reg.status !== 'CONFIRMED') throw notConfirmed();
  const event = await db.event.findUniqueOrThrow({ where: { id: eventId }, select: { name: true } });
  const dto = toStaffDto(reg);
  const amountCents = dto.balanceCents ?? 0;
  if (amountCents <= 0) throw new AppError(409, 'NO_DIFFERENCE', 'Não há diferença a cobrar nesta inscrição.');
  const open = dto.differencePix;
  if (open && open.amountCents - open.feeCents === amountCents && new Date(open.expiresAt) > now) return dto;

  // A chamada ao gateway fica fora da transação; a gravação confere de novo o saldo, com a inscrição travada.
  const charge = await createDifferencePixCharge(
    deps,
    { registrationId: id, amountCents, description: `Diferença de categoria ${reg.eventCategory.category.name} - ${event.name}`, payerEmail: reg.pilot.email },
    now,
  );
  await db.$transaction(async (tx) => {
    const { balance, reg: fresh } = await lockedBalance(tx, id);
    if (fresh.status !== 'CONFIRMED' || balance !== amountCents) throw changed();
    // Uma cobrança em aberto por inscrição (índice do banco): a anterior vence.
    await tx.payment.updateMany({ where: { registrationId: id, status: 'PENDING' }, data: { status: 'EXPIRED' } });
    await tx.payment.create({
      data: {
        id: charge.id,
        registrationId: id,
        provider: charge.provider,
        providerChargeId: charge.providerChargeId,
        amountCents: charge.amountCents,
        feeCents: charge.feeCents,
        purpose: 'CATEGORY_DIFFERENCE',
        pixCopyPaste: charge.pixCopyPaste,
        expiresAt: charge.expiresAt,
        lastCheckedAt: now,
      },
    });
    await tx.auditLog.create({
      data: {
        entityType: 'registration',
        entityId: id,
        action: 'registration.difference.pix',
        after: { paymentId: charge.id, provider: charge.provider, amountCents: charge.amountCents, feeCents: charge.feeCents, differenceCents: amountCents },
        userId: user.id,
        createdAt: now,
      },
    });
  });
  return toStaffDto(await findInEvent(db, eventId, id));
}

/** Diferença recebida por fora (dinheiro, comprovante do Pix manual conferido): baixa o saldo, com motivo. */
export async function receiveDifference(db: PrismaClient, eventId: string, id: string, body: unknown, user: SessionUser, now: Date): Promise<StaffRegistrationDto> {
  const { reason } = differenceReasonSchema.parse(body);
  await editableEvent(db, eventId);
  await findInEvent(db, eventId, id);
  await db.$transaction(async (tx) => {
    const { reg, balance, open } = await lockedBalance(tx, id);
    if (reg.status !== 'CONFIRMED') throw notConfirmed();
    if (balance <= 0) throw new AppError(409, 'NO_DIFFERENCE', 'Não há diferença a receber nesta inscrição.');
    const openDifference = open.find((p) => p.purpose === 'CATEGORY_DIFFERENCE');
    let payment: { id: string; provider: string; amountCents: number };
    if (openDifference && openDifference.provider === MANUAL_PIX_PROVIDER && openDifference.amountCents === balance) {
      // O BR Code do Pix manual é nosso: o comprovante conferido o torna pago.
      const { count } = await tx.payment.updateMany({ where: { id: openDifference.id, status: 'PENDING' }, data: { status: 'PAID', paidAt: now } });
      if (count !== 1) throw changed();
      payment = openDifference;
    } else {
      // Pix do Mercado Pago em aberto não é marcado pago (o dinheiro não passou por ele): vence, e a baixa vira
      // um pagamento "manual". Se o piloto ainda pagar o QR, o saldo fica negativo (a devolver).
      await tx.payment.updateMany({ where: { registrationId: id, status: 'PENDING' }, data: { status: 'EXPIRED' } });
      const paymentId = randomUUID();
      payment = await tx.payment.create({
        data: {
          id: paymentId,
          registrationId: id,
          provider: MANUAL_PROVIDER,
          providerChargeId: paymentId,
          amountCents: balance,
          purpose: 'CATEGORY_DIFFERENCE',
          status: 'PAID',
          pixCopyPaste: '',
          expiresAt: now,
          paidAt: now,
        },
      });
    }
    await tx.auditLog.create({
      data: {
        entityType: 'registration',
        entityId: id,
        action: 'registration.difference.manual',
        before: { balanceCents: balance },
        after: { balanceCents: 0, paymentId: payment.id, provider: payment.provider, amountCents: payment.amountCents },
        reason,
        userId: user.id,
        createdAt: now,
      },
    });
  });
  return toStaffDto(await findInEvent(db, eventId, id));
}

/** O organizador devolveu ao piloto (fora do sistema) a diferença da categoria mais barata: registra, com motivo. */
export async function refundDifference(db: PrismaClient, eventId: string, id: string, body: unknown, user: SessionUser, now: Date): Promise<StaffRegistrationDto> {
  const { reason } = differenceReasonSchema.parse(body);
  await editableEvent(db, eventId);
  await findInEvent(db, eventId, id);
  await db.$transaction(async (tx) => {
    const { reg, balance } = await lockedBalance(tx, id);
    if (reg.status !== 'CONFIRMED') throw notConfirmed();
    if (balance >= 0) throw new AppError(409, 'NO_REFUND', 'Não há diferença a devolver nesta inscrição.');
    const refundedCents = reg.refundedCents - balance;
    await tx.registration.update({ where: { id }, data: { refundedCents } });
    await tx.auditLog.create({
      data: {
        entityType: 'registration',
        entityId: id,
        action: 'registration.difference.refund',
        before: { refundedCents: reg.refundedCents, balanceCents: balance },
        after: { refundedCents, balanceCents: 0, amountCents: -balance },
        reason,
        userId: user.id,
        createdAt: now,
      },
    });
  });
  return toStaffDto(await findInEvent(db, eventId, id));
}
