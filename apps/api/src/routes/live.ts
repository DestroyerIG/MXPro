import type { FastifyInstance } from 'fastify';
import { AppError } from '../errors.ts';
import { findCurrentLiveEventId } from '../live/live-event.service.ts';
import { currentOfficialResultId, officialFile } from '../results/official-files.ts';
import { streamLiveEvent } from '../live/live-stream.ts';
import { eventDayKey } from '@mxpro/shared';
import { readSponsorImage } from '../events/sponsors.service.ts';
import { sendStoredImage } from './event-logo-response.ts';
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
 * Rotas públicas do ao vivo (spec §5.3): só GET, sem login, só leitura. O rate limit é folgado (padrão 300/min por IP, `PUBLIC_RATE_LIMIT_PER_MIN`)
 * porque muita gente na pista sai pelo mesmo IP; o cache do barramento (`app.live`) absorve o resto.
 */
export async function liveRoutes(app: FastifyInstance, options: { publicRateLimitPerMin: number }): Promise<void> {
  const opts = { config: { rateLimit: { max: options.publicRateLimitPerMin, timeWindow: '1 minute' } } };
  const cache = (reply: { header: (k: string, v: string) => unknown }) => reply.header('cache-control', 'public, max-age=2');

  app.get('/public/live/current', opts, async (_request, reply) => {
    cache(reply);
    return { eventId: await findCurrentLiveEventId(app.db, app.now()) };
  });

  app.get('/public/live/events/:eventId', opts, async (request, reply) => {
    cache(reply);
    const dto = await app.live.getEvent(eventId(request.params));
    if (!dto) throw new AppError(404, 'EVENT_NOT_FOUND', 'Evento não encontrado.');
    return dto;
  });

  // Logo de patrocinador enviado como arquivo: só de evento público (PUBLISHED/FINISHED), senão 404.
  app.get('/public/live/events/:eventId/sponsor-images/:imageId', opts, async (request, reply) => {
    const imageId = idParam(request.params, 'SPONSOR_IMAGE_NOT_FOUND', 'Imagem não encontrada.', 'imageId');
    const image = await readSponsorImage(app.db, eventId(request.params), imageId, { publicOnly: true });
    return sendStoredImage(request, reply, image, { publicOnly: true });
  });

  app.get('/public/live/heats/:heatId', opts, async (request, reply) => {
    cache(reply);
    const dto = await app.live.getHeat(heatId(request.params));
    if (!dto) throw new AppError(404, 'HEAT_NOT_FOUND', 'Bateria não encontrada.');
    return dto;
  });

  app.get('/public/live/events/:eventId/categories/:categoryId/day', opts, async (request, reply) => {
    cache(reply);
    const evId = eventId(request.params);
    const catId = categoryId(request.params);
    const { dia } = request.query as { dia?: string };
    if (dia !== undefined && !validDay(dia)) throw new AppError(400, 'INVALID_DAY', 'Dia inválido. Use o formato AAAA-MM-DD.');

    const event = await app.live.getEvent(evId);
    if (!event) throw new AppError(404, 'EVENT_NOT_FOUND', 'Evento não encontrado.');
    if (!event.categories.some((c) => c.id === catId)) throw new AppError(404, 'CATEGORY_NOT_FOUND', 'Categoria não encontrada.');

    // Sem `dia`: hoje, se houver baterias hoje; senão o último dia com baterias.
    const today = eventDayKey(app.now().getTime(), event.timeZone);
    const day = dia ?? (event.days.includes(today) ? today : event.days.at(-1));
    if (!day) throw new AppError(404, 'DAY_NOT_FOUND', 'Este evento ainda não tem dia com baterias.');

    const dto = await app.live.getDay(evId, catId, day);
    if (!dto) throw new AppError(404, 'CATEGORY_NOT_FOUND', 'Categoria não encontrada.');
    return dto;
  });

  // PDF oficial da revisão vigente (spec §5.6). Cache curto: reabrir ou sair revisão nova muda o arquivo.
  app.get('/public/live/events/:eventId/official/:categoryId/:day.pdf', opts, async (request, reply) => {
    const evId = eventId(request.params);
    const catId = categoryId(request.params);
    const { day } = request.params as { day: string };
    if (!validDay(day)) throw new AppError(400, 'INVALID_DAY', 'Dia inválido. Use o formato AAAA-MM-DD.');
    // Mesma regra das rotas vizinhas: evento em rascunho ou cancelado não existe para o público.
    if (!(await app.live.getEvent(evId))) throw new AppError(404, 'EVENT_NOT_FOUND', 'Evento não encontrado.');
    const id = await currentOfficialResultId(app.db, evId, catId, day);
    const file = await officialFile(app.db, evId, id, 'pdf', { log: request.log });
    return reply
      .header('content-type', file.contentType)
      .header('content-disposition', `attachment; filename="${file.fileName}"`)
      .header('cache-control', 'public, max-age=30')
      .send(file.body);
  });

  // Sem rate limit por IP de propósito (spec §5.3): o teto é global, de conexões abertas (`LIVE_BUSY`).
  app.get('/public/live/events/:eventId/stream', async (request, reply) => {
    await streamLiveEvent(app.live, eventId(request.params), request, reply);
  });
}
