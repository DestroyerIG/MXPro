import type { FastifyInstance } from 'fastify';
import { enduroGrid, saveEnduroTimes } from '../enduro/enduro-times.service.ts';
import { AppError } from '../errors.ts';
import { idParam } from './params.ts';

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

/** Grade de tempos do Enduro (spec §6): só ORGANIZER e SECRETARY, a regra fica no service. */
export async function enduroRoutes(app: FastifyInstance): Promise<void> {
  const staff = app.requireRole('ORGANIZER', 'SECRETARY');
  const params = (raw: unknown) => {
    const day = (raw as { day?: unknown } | null)?.day;
    if (typeof day !== 'string' || !DAY_RE.test(day)) throw new AppError(404, 'ENDURO_DAY_NOT_FOUND', 'Este dia não faz parte do evento.');
    return {
      eventId: idParam(raw, 'EVENT_NOT_FOUND', 'Evento não encontrado.'),
      eventCategoryId: idParam(raw, 'CATEGORY_NOT_FOUND', 'Categoria não encontrada.', 'eventCategoryId'),
      day,
    };
  };

  app.get('/events/:id/enduro/:eventCategoryId/:day', { preHandler: staff }, async (request) => {
    const p = params(request.params);
    return enduroGrid(app.db, p.eventId, p.eventCategoryId, p.day);
  });

  app.post('/events/:id/enduro/:eventCategoryId/:day/times', { preHandler: staff }, async (request) => {
    const p = params(request.params);
    return saveEnduroTimes(app.db, p.eventId, p.eventCategoryId, p.day, request.body, request.user!.id);
  });
}
