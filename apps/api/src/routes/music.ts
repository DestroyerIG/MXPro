import type { FastifyInstance } from 'fastify';
import { type MusicContext, confirmTrack, createTrack, getLibrary, removeTrack, renameTrack, reorderTracks } from '../music/music.service.ts';
import { idParam } from './params.ts';

const trackId = (params: unknown) => idParam(params, 'MUSIC_NOT_FOUND', 'Música não encontrada. Atualize a página.');

/** Músicas do telão (ADR 0015): só o organizador. A TV recebe a lista pela rota dela (`/public/screens/me`). */
export async function musicRoutes(app: FastifyInstance): Promise<void> {
  const organizer = { preHandler: app.requireRole('ORGANIZER') };
  const ctx: MusicContext = { db: app.db, storage: app.musicStorage, log: app.log };

  app.get('/music', organizer, async () => getLibrary(ctx));
  app.post('/music/tracks', organizer, async (request, reply) => reply.status(201).send(await createTrack(ctx, request.body, request.user!.id, app.now())));
  app.post('/music/tracks/:id/confirm', organizer, async (request) => confirmTrack(ctx, trackId(request.params), request.user!.id));
  app.patch('/music/tracks/:id', organizer, async (request) => renameTrack(ctx, trackId(request.params), request.body, request.user!.id));
  app.put('/music/order', organizer, async (request) => reorderTracks(ctx, request.body, request.user!.id));
  app.delete('/music/tracks/:id', organizer, async (request, reply) => {
    await removeTrack(ctx, trackId(request.params), request.user!.id);
    return reply.status(204).send();
  });
}
