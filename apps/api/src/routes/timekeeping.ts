import type { HeatPackDto, TimekeepingHeatDto, TimingEventsPage, TimingSyncResponse } from '@mxpro/shared';
import { createHash } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { AppError } from '../errors.ts';
import { getHeatPack, listTimekeepingHeats } from '../timing/timekeeping-heats.service.ts';
import { ingestTimingBatch, listTimingEventsSince } from '../timing/timing-events.service.ts';
import { idParam } from './params.ts';

/** Telas da cronometragem: escolher a bateria e baixar o pacote offline. Só cronometrista e organizador. */
export async function timekeepingRoutes(app: FastifyInstance): Promise<void> {
  const timekeeping = app.requireRole('TIMEKEEPER', 'ORGANIZER');

  app.get('/timekeeping/heats', { preHandler: timekeeping }, async (): Promise<TimekeepingHeatDto[]> => listTimekeepingHeats(app.db, app.now()));

  app.get('/timekeeping/heats/:heatId', { preHandler: timekeeping }, async (request): Promise<HeatPackDto> => {
    const heatId = idParam(request.params, 'HEAT_NOT_FOUND', 'Bateria não encontrada.', 'heatId');
    return getHeatPack(app.db, heatId, app.now());
  });

  // Lançamentos da pista: lote de até 200 eventos (cabe folgado em 512 KiB). O limite é por sessão, não por
  // IP: no autódromo todos os tablets saem pelo mesmo IP. O plugin de cookies roda antes do rate limit, então
  // `request.cookies` já está lido aqui; guardamos só um hash curto do token, nunca o token.
  const sessionKey = (request: { cookies: Record<string, string | undefined>; ip: string }): string => {
    const token = request.cookies[app.sessionCookie];
    return token ? `sess:${createHash('sha256').update(token).digest('hex').slice(0, 16)}` : request.ip;
  };
  app.post(
    '/timekeeping/heats/:heatId/events',
    { preHandler: timekeeping, bodyLimit: 512 * 1024, config: { rateLimit: { max: 120, timeWindow: '1 minute', keyGenerator: sessionKey } } },
    async (request): Promise<TimingSyncResponse> => {
      const heatId = idParam(request.params, 'HEAT_NOT_FOUND', 'Bateria não encontrada.', 'heatId');
      const result = await ingestTimingBatch(app.db, heatId, request.user!.id, request.body, () => app.now());
      // Depois do commit: avisa o ao vivo (não espera o recálculo; o lote é sempre de UMA bateria).
      if (result.accepted.length > 0) app.live.notifyHeatChanged(heatId);
      return result;
    },
  );

  // Leitura incremental: `since` é o cursor opaco devolvido na página anterior (ausente = do começo).
  app.get('/timekeeping/heats/:heatId/events', { preHandler: timekeeping }, async (request): Promise<TimingEventsPage> => {
    const heatId = idParam(request.params, 'HEAT_NOT_FOUND', 'Bateria não encontrada.', 'heatId');
    const query = z.object({ since: z.string().min(1).max(200).optional() }).safeParse(request.query);
    if (!query.success) throw new AppError(400, 'INVALID_CURSOR', 'Cursor inválido. Recarregue os lançamentos da bateria.');
    return listTimingEventsSince(app.db, heatId, query.data.since ?? null, app.now());
  });
}
