import type { Prisma, PrismaClient } from '@mxpro/db';
import { type EventDeletionSummaryDto, deleteConfirmationMatches, deleteEventSchema } from '@mxpro/shared';
import { AppError } from '../errors.ts';
import { MANUAL_PIX_PROVIDER } from '../payments/pix.service.ts';

/**
 * Exclusão do evento com tudo o que ele tem (ADR 0011). É a ÚNICA exceção consciente às tabelas append-only:
 * a transação liga `mxpro.purge_event` e os triggers de `timing_events`/`enduro_stage_times` deixam passar o DELETE
 * só das linhas deste evento (UPDATE continua proibido). Consentimentos (LGPD), pilotos, categorias do catálogo e o
 * campeonato ficam.
 */

type Db = PrismaClient | Prisma.TransactionClient;

const notFound = () => new AppError(404, 'EVENT_NOT_FOUND', 'Evento não encontrado.');

/** Evento grande (milhares de passagens) apaga em poucos segundos; a folga evita cortar no meio. */
const TRANSACTION_OPTIONS = { maxWait: 10_000, timeout: 60_000 } as const;

async function summarize(db: Db, eventId: string, now: Date) {
  const event = await db.event.findUnique({
    where: { id: eventId },
    select: { name: true, status: true, startDate: true, endDate: true, championship: { select: { name: true } } },
  });
  if (!event) throw notFound();
  const byEvent = { registration: { eventId } };
  const [categories, heats, registrations, payments, paidPayments, pendingPayments, timingEvents, enduroTimes, officialResults] =
    await Promise.all([
      db.eventCategory.count({ where: { eventId } }),
      db.heat.count({ where: { eventId } }),
      db.registration.count({ where: { eventId } }),
      db.payment.count({ where: byEvent }),
      db.payment.count({ where: { ...byEvent, status: 'PAID' } }),
      // Pix manual vencido fica PENDING (ninguém o expira) e não é "pagamento pendente" de verdade.
      db.payment.count({ where: { ...byEvent, status: 'PENDING', NOT: { provider: MANUAL_PIX_PROVIDER, expiresAt: { lte: now } } } }),
      db.timingEvent.count({ where: { heat: { eventId } } }),
      db.enduroStageTime.count({ where: { eventCategory: { eventId } } }),
      db.officialResult.count({ where: { eventId } }),
    ]);
  const summary: EventDeletionSummaryDto = {
    eventName: event.name,
    categories,
    heats,
    registrations,
    payments,
    paidPayments,
    pendingPayments,
    timingEvents,
    enduroTimes,
    officialResults,
    championshipName: event.championship?.name ?? null,
  };
  return { event, summary };
}

/** Prévia para a tela de confirmação: o que vai ser apagado. */
export async function getDeletionSummary(db: PrismaClient, eventId: string, now: Date = new Date()): Promise<EventDeletionSummaryDto> {
  return (await summarize(db, eventId, now)).summary;
}

/** O que a exclusão apagou (a rota usa para limpar o cache do ao vivo). */
export interface DeletedEvent {
  summary: EventDeletionSummaryDto;
  /** Id normalizado (minúsculas): é a chave dos caches do ao vivo. */
  eventId: string;
  heatIds: string[];
}

/**
 * Apaga o evento e tudo ligado a ele numa transação só. A ordem respeita as FKs `Restrict`:
 * tempos → grids → resultados oficiais → consentimentos soltos → pagamentos → inscrições → baterias → evento
 * (as categorias do evento, versões de regras, grids do enduro e patrocinadores saem em cascata com o evento).
 */
export async function deleteEventCompletely(
  db: PrismaClient,
  rawEventId: string,
  body: unknown,
  userId: string,
  now: Date = new Date(),
): Promise<DeletedEvent> {
  const { confirmName } = deleteEventSchema.parse(body);
  // UUID da URL pode vir em maiúsculas; a chave de purga é comparada como texto.
  const eventId = rawEventId.toLowerCase();

  return db.$transaction(async (tx) => {
    // Trava o evento: um segundo pedido igual espera este terminar e então recebe 404.
    const locked = await tx.$queryRaw<unknown[]>`SELECT 1 FROM "events" WHERE "id" = ${eventId}::uuid FOR UPDATE`;
    if (locked.length === 0) throw notFound();

    const { event, summary } = await summarize(tx, eventId, now);
    if (!deleteConfirmationMatches(event.name, confirmName)) {
      throw new AppError(400, 'EVENT_NAME_MISMATCH', 'Digite o nome do evento exatamente como aparece para confirmar.');
    }

    // LGPD: os termos perdem a inscrição; a auditoria guarda de qual inscrição/categoria do evento eles eram.
    const consents = (
      await tx.consent.findMany({
        where: { registration: { eventId } },
        select: {
          id: true,
          userId: true,
          registrationId: true,
          registration: { select: { raceNumber: true, eventCategoryId: true, eventCategory: { select: { category: { select: { name: true } } } } } },
        },
        orderBy: { id: 'asc' },
      })
    ).map((c) => ({
      id: c.id,
      userId: c.userId,
      registrationId: c.registrationId,
      raceNumber: c.registration?.raceNumber ?? null,
      eventCategoryId: c.registration?.eventCategoryId ?? null,
      categoryName: c.registration?.eventCategory.category.name ?? null,
    }));

    await tx.auditLog.create({
      data: {
        entityType: 'event',
        entityId: eventId,
        action: 'event.delete',
        before: {
          ...summary,
          status: event.status,
          startDate: event.startDate.toISOString().slice(0, 10),
          endDate: event.endDate.toISOString().slice(0, 10),
          consents,
        },
        userId,
      },
    });

    // Só vale até o fim desta transação (is_local = true); o id vai como parâmetro, nunca concatenado.
    await tx.$executeRaw`SELECT set_config('mxpro.purge_event', ${eventId}, true)`;

    const heatIds = (await tx.heat.findMany({ where: { eventId }, select: { id: true } })).map((h) => h.id);
    const byRegistration = { registration: { eventId } };

    await tx.timingEvent.deleteMany({ where: { heat: { eventId } } });
    await tx.enduroStageTime.deleteMany({ where: { eventCategory: { eventId } } });
    await tx.enduroStartList.deleteMany({ where: { eventCategory: { eventId } } }); // posições em cascata
    await tx.gridPosition.deleteMany({ where: { heat: { eventId } } });
    await tx.officialResult.deleteMany({ where: { eventId } });
    // LGPD: a prova do aceite continua; só perde o vínculo com a inscrição apagada.
    await tx.consent.updateMany({ where: byRegistration, data: { registrationId: null } });
    // `PaymentWebhookEvent` não tem vínculo com o pagamento (guarda o aviso como chegou): fica.
    await tx.payment.deleteMany({ where: byRegistration });
    await tx.registration.deleteMany({ where: { eventId } });
    await tx.heat.deleteMany({ where: { eventId } }); // categorias da bateria em cascata
    await tx.event.delete({ where: { id: eventId } });

    return { summary, heatIds, eventId };
  }, TRANSACTION_OPTIONS);
}
