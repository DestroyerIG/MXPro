import type { FastifyInstance } from 'fastify';
import { AppError } from '../errors.ts';
import { computeLiveDay } from '../live/live-day.service.ts';
import { computeLiveEvent, findCurrentLiveEventId } from '../live/live-event.service.ts';
import { computeLiveHeat } from '../live/live-heat.service.ts';
import { eventDayKey } from '@mxpro/shared';
import { idParam } from './params.ts';

const eventId = (p: unknown) => idParam(p, 'EVENT_NOT_FOUND', 'Evento não encontrado.', 'eventId');
const heatId = (p: unknown) => idParam(p, 'HEAT_NOT_FOUND', 'Bateria não encontrada.', 'heatId');
const categoryId = (p: unknown) => idParam(p, 'CATEGORY_NOT_FOUND', 'Categoria não encontrada.', 'categoryId');
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

function validDay(value: string): boolean {
  if (!DAY_RE.test(value)) return false;
  const d = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === value;
}

/**
 * Rotas públicas do ao vivo (spec §5.3): só GET, sem login, só leitura. O rate limit é folgado (300/min por IP)
 * porque muita gente na pista sai pelo mesmo IP; o cache de 2 s absorve o resto.
 */
export async function liveRoutes(app: FastifyInstance): Promise<void> {
  const opts = { config: { rateLimit: { max: 300, timeWindow: '1 minute' } } };
  const cache = (reply: { header: (k: string, v: string) => unknown }) => reply.header('cache-control', 'public, max-age=2');

  app.get('/public/live/current', opts, async (_request, reply) => {
    cache(reply);
    return { eventId: await findCurrentLiveEventId(app.db, app.now()) };
  });

  app.get('/public/live/events/:eventId', opts, async (request, reply) => {
    cache(reply);
    const dto = await computeLiveEvent(app.db, eventId(request.params), app.now());
    if (!dto) throw new AppError(404, 'EVENT_NOT_FOUND', 'Evento não encontrado.');
    return dto;
  });

  app.get('/public/live/heats/:heatId', opts, async (request, reply) => {
    cache(reply);
    // Versão 0 até o cache da bateria (Task 6) assumir a numeração.
    const dto = await computeLiveHeat(app.db, heatId(request.params), 0, app.now(), request.log);
    if (!dto) throw new AppError(404, 'HEAT_NOT_FOUND', 'Bateria não encontrada.');
    return dto;
  });

  app.get('/public/live/events/:eventId/categories/:categoryId/day', opts, async (request, reply) => {
    cache(reply);
    const evId = eventId(request.params);
    const catId = categoryId(request.params);
    const { dia } = request.query as { dia?: string };
    if (dia !== undefined && !validDay(dia)) throw new AppError(400, 'INVALID_DAY', 'Dia inválido. Use o formato AAAA-MM-DD.');

    const event = await computeLiveEvent(app.db, evId, app.now());
    if (!event) throw new AppError(404, 'EVENT_NOT_FOUND', 'Evento não encontrado.');
    if (!event.categories.some((c) => c.id === catId)) throw new AppError(404, 'CATEGORY_NOT_FOUND', 'Categoria não encontrada.');

    // Sem `dia`: hoje, se houver baterias hoje; senão o último dia com baterias.
    const today = eventDayKey(app.now().getTime(), event.timeZone);
    const day = dia ?? (event.days.includes(today) ? today : event.days.at(-1));
    if (!day) throw new AppError(404, 'DAY_NOT_FOUND', 'Este evento ainda não tem dia com baterias.');

    const dto = await computeLiveDay(app.db, evId, catId, day, app.now(), request.log);
    if (!dto) throw new AppError(404, 'CATEGORY_NOT_FOUND', 'Categoria não encontrada.');
    return dto;
  });
}
