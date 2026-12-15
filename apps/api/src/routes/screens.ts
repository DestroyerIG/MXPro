import { type CreateScreenResponse, SCREEN_SOUND_HEADER, SCREEN_TOKEN_HEADER } from '@mxpro/shared';
import type { FastifyInstance } from 'fastify';
import { createScreen, getScreenState, listScreens, pairScreen, unpairScreen, updateScreen, updateScreenSound } from '../screens/screens.service.ts';
import { idParam } from './params.ts';

const screenId = (params: unknown) => idParam(params, 'SCREEN_NOT_FOUND', 'TV não encontrada.');

/**
 * Telões (ADR 0013).
 * - Públicas (a TV não tem login): pedir um código e perguntar o que mostrar. O token vai num cabeçalho,
 *   fora da URL, para não aparecer em log.
 * - Equipe (organizador e secretaria): conectar a TV pelo código, trocar o que ela mostra, a música e desconectar.
 */
export async function screenRoutes(app: FastifyInstance, options: { publicRateLimitPerMin: number }): Promise<void> {
  // Pedir código: pouco por IP (cada TV pede um a cada 10 min), o bastante para várias TVs na mesma rede.
  app.post('/public/screens', { config: { rateLimit: { max: 20, timeWindow: '1 minute' } } }, async (_request, reply) => {
    reply.header('cache-control', 'no-store');
    return reply.status(201).send((await createScreen(app.db, app.now())) satisfies CreateScreenResponse);
  });

  // A TV pergunta a cada 2 s (aguardando) ou 10 s (conectada): mesmo limite folgado das rotas do ao vivo.
  app.get('/public/screens/me', { config: { rateLimit: { max: options.publicRateLimitPerMin, timeWindow: '1 minute' } } }, async (request, reply) => {
    reply.header('cache-control', 'no-store');
    const token = request.headers[SCREEN_TOKEN_HEADER];
    const sound = request.headers[SCREEN_SOUND_HEADER];
    return getScreenState(app.db, app.musicStorage, typeof token === 'string' ? token : '', typeof sound === 'string' ? sound : undefined, app.now());
  });

  const staff = { preHandler: app.requireRole('ORGANIZER', 'SECRETARY') };

  app.get('/screens', staff, async () => listScreens(app.db, app.musicStorage, app.now()));

  // Limite contra chutar códigos (são só 10 mil): mesmo logado, poucas tentativas por minuto.
  app.post('/screens/pair', { ...staff, config: { rateLimit: { max: 10, timeWindow: '1 minute' } } }, async (request, reply) =>
    reply.status(201).send(await pairScreen(app.db, request.body, request.user!.id, app.now())),
  );

  app.patch('/screens/:id', staff, async (request) => updateScreen(app.db, screenId(request.params), request.body, request.user!.id, app.now()));

  app.patch('/screens/:id/sound', staff, async (request) => updateScreenSound(app.db, screenId(request.params), request.body, request.user!.id, app.now()));

  app.delete('/screens/:id', staff, async (request, reply) => {
    await unpairScreen(app.db, screenId(request.params), request.user!.id);
    return reply.status(204).send();
  });
}
