import type { StaffUsersResponse } from '@mxpro/shared';
import type { FastifyInstance } from 'fastify';
import {
  createStaffAccessLink,
  createStaffUser,
  deactivateStaffUser,
  listStaffUsers,
  reactivateStaffUser,
  updateStaffUser,
} from '../auth/staff-users.service.ts';
import { idParam } from './params.ts';

const userId = (params: unknown) => idParam(params, 'USER_NOT_FOUND', 'Pessoa da equipe não encontrada.');

/**
 * Equipe da organização: só o organizador (autorização no backend, §1). Rotas finas: o service guarda as
 * travas (SELF_CHANGE, LAST_ORGANIZER) e a auditoria. O token do link sai só nas respostas de criação.
 */
export async function userRoutes(app: FastifyInstance): Promise<void> {
  const organizer = { preHandler: app.requireRole('ORGANIZER') };

  app.get('/users', organizer, async () => ({ users: await listStaffUsers(app.db) }) satisfies StaffUsersResponse);

  app.post('/users', organizer, async (request, reply) => {
    const created = await createStaffUser(app.db, request.body, request.user!.id, app.now());
    request.log.info({ userId: created.user.id, role: created.user.role }, 'pessoa da equipe criada');
    return reply.status(201).send(created);
  });

  app.patch('/users/:id', organizer, async (request) =>
    updateStaffUser(app.db, userId(request.params), request.body, request.user!.id),
  );

  app.post('/users/:id/deactivate', organizer, async (request) =>
    deactivateStaffUser(app.db, userId(request.params), request.user!.id, app.now()),
  );

  app.post('/users/:id/reactivate', organizer, async (request) =>
    reactivateStaffUser(app.db, userId(request.params), request.user!.id),
  );

  app.post('/users/:id/access-link', organizer, async (request, reply) => {
    const link = await createStaffAccessLink(app.db, userId(request.params), request.user!.id, app.now());
    return reply.status(201).send(link);
  });
}
