import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { getPilotProfile, updatePilotProfile } from '../auth/profile.service.ts';
import { notInChampionship, pilotChampionshipStandings, pilotHistory, pilotSummary } from '../championship/pilot.service.ts';

const standingsQuery = z.object({ categoryId: z.uuid('Informe uma categoria válida.') });

/**
 * Área do piloto (fase 7, spec §7.3). Só PILOT, e sempre os dados do usuário da sessão:
 * nenhuma rota aceita id de piloto na URL.
 */
export async function pilotRoutes(app: FastifyInstance): Promise<void> {
  const pilot = app.requireRole('PILOT');

  // "Meu perfil": nome e WhatsApp do próprio piloto (o e-mail é o login e não muda por aqui).
  app.get('/me/profile', { preHandler: pilot }, async (request) => getPilotProfile(app.db, request.user!.id));
  app.patch('/me/profile', { preHandler: pilot }, async (request) => updatePilotProfile(app.db, request.user!.id, request.body));

  app.get('/me/pilot/summary', { preHandler: pilot }, async (request) => pilotSummary(app.db, request.user!.id, app.now()));

  app.get('/me/pilot/history', { preHandler: pilot }, async (request) => pilotHistory(app.db, request.user!.id));

  app.get('/me/championships/:id/standings', { preHandler: pilot }, async (request) => {
    const { categoryId } = standingsQuery.parse(request.query ?? {});
    // Id malformado é um campeonato que o piloto não disputa (mesmo 404, sem revelar o que existe).
    const id = z.object({ id: z.uuid() }).safeParse(request.params);
    if (!id.success) throw notInChampionship();
    return pilotChampionshipStandings(app.db, request.user!.id, id.data.id, categoryId, app.now());
  });
}
