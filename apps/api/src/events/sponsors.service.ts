import type { PrismaClient } from '@mxpro/db';
import { type EventSponsorDto, sponsorsUpdateSchema } from '@mxpro/shared';
import { existingEvent } from './event-guard.ts';

const select = { id: true, name: true, logoUrl: true, position: true } as const;

/** Patrocinadores do evento, na ordem de exibição (também usada pela rota pública ao vivo). */
export async function listSponsors(db: Pick<PrismaClient, 'eventSponsor'>, eventId: string): Promise<EventSponsorDto[]> {
  return db.eventSponsor.findMany({ where: { eventId }, orderBy: { position: 'asc' }, select });
}

/**
 * Substitui a lista inteira: a ordem do array vira `position`. Patrocinador não é evento de
 * tempo, então pode ser apagado; a troca fica registrada na auditoria (antes e depois).
 */
export async function replaceSponsors(db: PrismaClient, eventId: string, body: unknown, userId: string): Promise<EventSponsorDto[]> {
  await existingEvent(db, eventId);
  const { sponsors } = sponsorsUpdateSchema.parse(body);
  return db.$transaction(async (tx) => {
    const before = await listSponsors(tx, eventId);
    await tx.eventSponsor.deleteMany({ where: { eventId } });
    await tx.eventSponsor.createMany({ data: sponsors.map((s, position) => ({ eventId, name: s.name, logoUrl: s.logoUrl, position })) });
    const after = await listSponsors(tx, eventId);
    await tx.auditLog.create({
      data: {
        entityType: 'event',
        entityId: eventId,
        action: 'event.sponsors.update',
        before: before.map(({ name, logoUrl }) => ({ name, logoUrl })),
        after: after.map(({ name, logoUrl }) => ({ name, logoUrl })),
        userId,
      },
    });
    return after;
  });
}
