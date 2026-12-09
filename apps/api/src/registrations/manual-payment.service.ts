import { Prisma, type PrismaClient } from '@mxpro/db';
import { type SessionUser, type StaffRegistrationDto, confirmPaymentSchema } from '@mxpro/shared';
import { AppError } from '../errors.ts';
import { editableEvent } from '../events/event-guard.ts';
import { MANUAL_PIX_PROVIDER, MANUAL_PROVIDER } from '../payments/pix.service.ts';
import { checkSlots, expireStaleHolds, lockCategory } from './registrations.service.ts';
import { findInEvent, toStaffDto } from './staff-registrations.service.ts';

/**
 * Baixa manual do pagamento pela equipe (CLAUDE.md §5.5: "baixa manual da secretaria/organizador,
 * auditada"). Vale em qualquer forma de recebimento: comprovante do Pix manual, dinheiro na
 * secretaria, Pix direto.
 */

const noSlot = () => new AppError(409, 'NO_SLOT', 'Não há mais vaga nesta categoria ou o piloto já tem outra inscrição ativa nela.');

export async function confirmPaymentManually(
  db: PrismaClient,
  eventId: string,
  id: string,
  body: unknown,
  user: SessionUser,
  now: Date,
): Promise<StaffRegistrationDto> {
  const { reason } = confirmPaymentSchema.parse(body);
  await editableEvent(db, eventId);
  const { eventCategoryId } = await findInEvent(db, eventId, id);

  try {
    await db.$transaction(async (tx) => {
      // Trava da categoria (vaga) + trava da linha: duas baixas simultâneas na mesma
      // inscrição ficam em fila; a segunda já encontra CONFIRMED e recebe 409.
      await lockCategory(tx, eventCategoryId);
      await tx.$executeRaw`SELECT 1 FROM "registrations" WHERE "id" = ${id}::uuid FOR UPDATE`;
      // Reserva vencida (ainda marcada como aguardando) é tratada como vencida: precisa de vaga.
      await expireStaleHolds(tx, { id }, now);
      const reg = await tx.registration.findUniqueOrThrow({
        where: { id },
        include: {
          eventCategory: { select: { id: true, maxEntries: true } },
          payments: { where: { status: { in: ['PENDING', 'PAID'] } }, orderBy: { createdAt: 'desc' } },
        },
      });
      if (reg.status === 'CONFIRMED') throw new AppError(409, 'ALREADY_CONFIRMED', 'Esta inscrição já está confirmada.');
      if (reg.status === 'CANCELED') throw new AppError(409, 'REGISTRATION_CANCELED', 'Esta inscrição foi cancelada.');

      if (reg.status === 'EXPIRED') {
        try {
          await checkSlots(tx, reg.eventCategory, { raceNumber: reg.raceNumber, pilotId: reg.pilotId, exceptId: id }, now);
        } catch (err) {
          if (err instanceof AppError && err.code === 'ALREADY_REGISTERED') {
            throw new AppError(409, 'PILOT_ALREADY_REGISTERED', 'O piloto já tem outra inscrição ativa nesta categoria.');
          }
          if (err instanceof AppError) throw noSlot();
          throw err;
        }
      }

      // - Pix manual em aberto (nosso BR Code): vira pago.
      // - Pix do Mercado Pago em aberto: NÃO é marcado pago (o dinheiro não passou por ele). Sai de
      //   "em aberto" (EXPIRED) e a baixa vira um pagamento "manual"; se o piloto ainda pagar o QR do
      //   Mercado Pago, o webhook registra a duplicidade (e um estorno dele não cancela a inscrição).
      // - Sem cobrança: pagamento "manual". Já havia pagamento recebido ("pago sem vaga"): não duplica.
      // Toda mudança de cobrança é condicional ao estado lido: nunca sobrescreve outra escrita.
      const open = reg.payments.find((p) => p.status === 'PENDING');
      const alreadyPaid = reg.payments.find((p) => p.status === 'PAID');
      const changed = () => new AppError(409, 'PAYMENT_CHANGED', 'O pagamento desta inscrição acabou de mudar. Atualize a página e confira a situação.');
      let payment: { id: string; provider: string; amountCents: number };
      if (open && open.provider === MANUAL_PIX_PROVIDER) {
        const { count } = await tx.payment.updateMany({ where: { id: open.id, status: 'PENDING' }, data: { status: 'PAID', paidAt: now } });
        if (count !== 1) throw changed();
        payment = { id: open.id, provider: open.provider, amountCents: open.amountCents };
      } else if (alreadyPaid) {
        payment = alreadyPaid;
      } else {
        if (open) {
          const { count } = await tx.payment.updateMany({ where: { id: open.id, status: 'PENDING' }, data: { status: 'EXPIRED' } });
          if (count !== 1) throw changed();
        }
        payment = await tx.payment.create({
          data: {
            registrationId: id,
            provider: MANUAL_PROVIDER,
            providerChargeId: id,
            amountCents: reg.entryFeeCents,
            status: 'PAID',
            pixCopyPaste: '',
            expiresAt: now,
            paidAt: now,
          },
        });
      }
      await tx.registration.update({ where: { id }, data: { status: 'CONFIRMED', confirmedAt: now, holdExpiresAt: null } });
      await tx.auditLog.create({
        data: {
          entityType: 'registration',
          entityId: id,
          action: 'registration.payment.manual',
          before: { status: reg.status, paymentId: open?.id ?? alreadyPaid?.id ?? null, paymentProvider: open?.provider ?? alreadyPaid?.provider ?? null },
          after: { status: 'CONFIRMED', paymentId: payment.id, provider: payment.provider, amountCents: payment.amountCents },
          reason,
          userId: user.id,
          createdAt: now,
        },
      });
    });
  } catch (err) {
    // Corrida que passou pelas checagens (índice único do nº de largada ou do piloto).
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') throw noSlot();
    throw err;
  }
  return toStaffDto(await findInEvent(db, eventId, id));
}
