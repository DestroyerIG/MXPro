import type { HeatPackDto, TimekeepingHeatDto } from '@mxpro/shared';
import type { FastifyInstance } from 'fastify';
import { getHeatPack, listTimekeepingHeats } from '../timing/timekeeping-heats.service.ts';
import { idParam } from './params.ts';

/** Telas da cronometragem: escolher a bateria e baixar o pacote offline. Só cronometrista e organizador. */
export async function timekeepingRoutes(app: FastifyInstance): Promise<void> {
  const timekeeping = app.requireRole('TIMEKEEPER', 'ORGANIZER');

  app.get('/timekeeping/heats', { preHandler: timekeeping }, async (): Promise<TimekeepingHeatDto[]> => listTimekeepingHeats(app.db, app.now()));

  app.get('/timekeeping/heats/:heatId', { preHandler: timekeeping }, async (request): Promise<HeatPackDto> => {
    const heatId = idParam(request.params, 'HEAT_NOT_FOUND', 'Bateria não encontrada.', 'heatId');
    return getHeatPack(app.db, heatId, app.now());
  });
}
