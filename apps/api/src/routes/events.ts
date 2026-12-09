import { cancelEventSchema, eventListQuerySchema } from '@mxpro/shared';
import type { FastifyInstance } from 'fastify';
import {
  cancelEvent,
  createEvent,
  getEvent,
  listEvents,
  publishEvent,
  updateEvent,
} from '../events/events.service.ts';
import { getEventDashboard } from '../events/dashboard.service.ts';
import { deleteEventCompletely, getDeletionSummary } from '../events/event-deletion.service.ts';
import { removeEventLogo, saveEventLogo } from '../events/event-logo.service.ts';
import { existingEvent } from '../events/event-guard.ts';
import { getBoardSettings, listSponsors, readSponsorImage, replaceSponsors, saveSponsorImage, updateBoardSettings } from '../events/sponsors.service.ts';
import { sendEventLogo, sendStoredImage } from './event-logo-response.ts';
import { idParam } from './params.ts';

const eventId = (params: unknown) => idParam(params, 'EVENT_NOT_FOUND', 'Evento não encontrado.');

/** Logo: base64 de 1 MB tem ~1,4 MB; 1,5 MB de corpo corta o resto antes de gastar memória. */
const LOGO_BODY_LIMIT = 1_500_000;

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

  // Imagens dos patrocinadores (mesmas regras da logo, ADR 0012): só o organizador envia; staff vê a prévia.
  app.post('/events/:id/sponsor-images', { preHandler: organizer, bodyLimit: LOGO_BODY_LIMIT }, async (request, reply) =>
    reply.status(201).send(await saveSponsorImage(app.db, eventId(request.params), request.body ?? {}, request.user!.id)),
  );

  app.get('/events/:id/sponsor-images/:imageId', { preHandler: staff }, async (request, reply) => {
    const imageId = idParam(request.params, 'SPONSOR_IMAGE_NOT_FOUND', 'Imagem não encontrada.', 'imageId');
    return sendStoredImage(request, reply, await readSponsorImage(app.db, eventId(request.params), imageId, { publicOnly: false }), { publicOnly: false });
  });

  // Opções do telão: staff lê; só o organizador altera.
  app.get('/events/:id/board', { preHandler: staff }, async (request) => getBoardSettings(app.db, eventId(request.params)));

  app.put('/events/:id/board', { preHandler: organizer }, async (request) =>
    updateBoardSettings(app.db, eventId(request.params), request.body ?? {}, request.user!.id),
  );

  // Logo do evento (ADR 0012): staff vê a prévia; só o organizador envia e remove.
  app.get('/events/:id/logo', { preHandler: staff }, async (request, reply) =>
    sendEventLogo(app, request, reply, eventId(request.params), { publicOnly: false }),
  );

  app.put('/events/:id/logo', { preHandler: organizer, bodyLimit: LOGO_BODY_LIMIT }, async (request) =>
    saveEventLogo(app.db, eventId(request.params), request.body ?? {}, request.user!.id),
  );

  app.delete('/events/:id/logo', { preHandler: organizer }, async (request, reply) => {
    await removeEventLogo(app.db, eventId(request.params), request.user!.id);
    return reply.status(204).send();
  });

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

  // Prévia da exclusão (o que vai ser apagado) para a tela de confirmação.
  app.get('/events/:id/deletion-summary', { preHandler: organizer }, async (request) =>
    getDeletionSummary(app.db, eventId(request.params), app.now()),
  );

  // Exclui o evento com tudo o que ele tem (ADR 0011); exige o nome do evento no corpo.
  app.delete('/events/:id', { preHandler: organizer }, async (request, reply) => {
    const id = eventId(request.params);
    const { summary, heatIds, eventId: deletedId } = await deleteEventCompletely(app.db, id, request.body ?? {}, request.user!.id, app.now());
    app.live.forgetEvent(deletedId, heatIds);
    request.log.warn({ userId: request.user?.id, eventId: id, summary }, 'evento excluído com tudo o que tinha');
    return reply.status(204).send();
  });
}
