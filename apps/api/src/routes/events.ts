import { cancelEventSchema, eventListQuerySchema } from '@mxpro/shared';
import type { FastifyInstance } from 'fastify';
import {
  cancelEvent,
  createEvent,
  deleteEvent,
  getEvent,
  listEvents,
  publishEvent,
  updateEvent,
} from '../events/events.service.ts';
import { getEventDashboard } from '../events/dashboard.service.ts';
import { existingEvent } from '../events/event-guard.ts';
import { listSponsors, replaceSponsors } from '../events/sponsors.service.ts';
import { idParam } from './params.ts';

const eventId = (params: unknown) => idParam(params, 'EVENT_NOT_FOUND', 'Evento não encontrado.');

/**
 * Eventos (etapas). Organizador e secretaria consultam; só o organizador cria, edita, publica,
 * cancela e exclui. As regras ficam no service; aqui só entrada, permissão e resposta.
 */
export async function eventRoutes(app: FastifyInstance): Promise<void> {
  const staff = app.requireRole('ORGANIZER', 'SECRETARY');
  const organizer = app.requireRole('ORGANIZER');

  app.get('/events', { preHandler: staff }, async (request) => {
    const filters = eventListQuerySchema.parse(request.query ?? {});
    return { events: await listEvents(app.db, filters, app.now()) };
  });

  app.get('/events/:id', { preHandler: staff }, async (request) => getEvent(app.db, eventId(request.params), app.now()));

  // Painel do evento (tela inicial do organizador/secretaria).
  app.get('/events/:id/dashboard', { preHandler: staff }, async (request) =>
    getEventDashboard(app.db, eventId(request.params), app.now()),
  );

  // Patrocinadores do telão: staff lê; só o organizador substitui a lista.
  app.get('/events/:id/sponsors', { preHandler: staff }, async (request) => {
    const id = eventId(request.params);
    await existingEvent(app.db, id);
    return { sponsors: await listSponsors(app.db, id) };
  });

  app.put('/events/:id/sponsors', { preHandler: organizer }, async (request) => ({
    sponsors: await replaceSponsors(app.db, eventId(request.params), request.body ?? {}, request.user!.id),
  }));

  app.post('/events', { preHandler: organizer }, async (request, reply) => {
    const event = await createEvent(app.db, request.body ?? {}, app.now());
    request.log.info({ userId: request.user?.id, eventId: event.id }, 'evento criado');
    return reply.status(201).send(event);
  });

  app.patch('/events/:id', { preHandler: organizer }, async (request) =>
    updateEvent(app.db, eventId(request.params), request.body ?? {}, app.now()),
  );

  app.post('/events/:id/publish', { preHandler: organizer }, async (request) => {
    const event = await publishEvent(app.db, eventId(request.params), app.now());
    request.log.info({ userId: request.user?.id, eventId: event.id }, 'evento publicado');
    return event;
  });

  app.post('/events/:id/cancel', { preHandler: organizer }, async (request) => {
    const id = eventId(request.params);
    const { reason } = cancelEventSchema.parse(request.body ?? {});
    const event = await cancelEvent(app.db, id, app.now());
    // Quem cancelou e por quê fica no log (a trilha de auditoria completa vem com a cronometragem).
    request.log.warn({ userId: request.user?.id, eventId: id, reason }, 'evento cancelado');
    return event;
  });

  app.delete('/events/:id', { preHandler: organizer }, async (request, reply) => {
    const id = eventId(request.params);
    await deleteEvent(app.db, id);
    request.log.info({ userId: request.user?.id, eventId: id }, 'evento excluído');
    return reply.status(204).send();
  });
}
