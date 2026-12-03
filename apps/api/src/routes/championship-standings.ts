import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { championshipStandings, standingsCategoryNotFound } from '../championship/standings.service.ts';
import { idParam } from './params.ts';

const championshipId = (params: unknown) => idParam(params, 'CHAMPIONSHIP_NOT_FOUND', 'Campeonato não encontrado.');

/** `?categoryId=` opcional; id malformado é uma categoria que não existe no campeonato (404). */
function categoryQuery(query: unknown): string | undefined {
  const parsed = z.object({ categoryId: z.uuid().optional() }).safeParse(query ?? {});
  if (!parsed.success) throw standingsCategoryNotFound();
  return parsed.data.categoryId;
}

/** Ranking do campeonato para a equipe (fase 7, spec §7.2): nome completo e `pilotId`. */
export async function championshipStandingsRoutes(app: FastifyInstance): Promise<void> {
  const staff = app.requireRole('ORGANIZER', 'SECRETARY');

  app.get('/championships/:id/standings', { preHandler: staff }, async (request) => {
    const categoryId = categoryQuery(request.query);
    return championshipStandings(app.db, championshipId(request.params), {
      nameMode: 'FULL',
      now: app.now(),
      ...(categoryId ? { categoryId } : {}),
    });
  });
}
