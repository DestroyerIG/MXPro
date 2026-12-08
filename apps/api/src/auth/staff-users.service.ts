import { Prisma, type PrismaClient } from '@mxpro/db';
import {
  type AccessLinkDto,
  type CreateStaffUserResponse,
  STAFF_ROLES,
  type StaffRole,
  type StaffUserDto,
  createStaffUserSchema,
  updateStaffUserSchema,
} from '@mxpro/shared';
import { AppError } from '../errors.ts';
import { isTransactionConflict, issueAccessLink, revokeAccessLinks } from './access-links.service.ts';

/**
 * Equipe da organização (organizador, secretaria, cronometrista). Só o organizador mexe aqui.
 * Pilotos ficam de fora: um id de piloto nessas rotas responde 404, como se não existisse.
 *
 * Travas: ninguém desativa nem troca o próprio perfil (SELF_CHANGE) e nenhuma ação deixa o sistema sem
 * organizador ativo (LAST_ORGANIZER). As alterações da equipe rodam com um advisory lock de transação:
 * dois organizadores se rebaixando ao mesmo tempo são serializados, e o segundo vê a contagem já atualizada.
 */

const staffSelect = {
  id: true,
  name: true,
  email: true,
  role: true,
  active: true,
  createdAt: true,
  passwordHash: true,
} satisfies Prisma.UserSelect;
type StaffRow = Prisma.UserGetPayload<{ select: typeof staffSelect }>;

const STAFF_WHERE = { role: { in: [...STAFF_ROLES] } } satisfies Prisma.UserWhereInput;

const notFound = () => new AppError(404, 'USER_NOT_FOUND', 'Pessoa da equipe não encontrada.');
const selfChange = () =>
  new AppError(409, 'SELF_CHANGE', 'Você não pode desativar nem mudar o perfil da sua própria conta. Peça a outro organizador.');
const lastOrganizer = () =>
  new AppError(409, 'LAST_ORGANIZER', 'O sistema precisa de pelo menos um organizador ativo.');
const emailTaken = () =>
  new AppError(409, 'EMAIL_TAKEN', 'Este e-mail já está em uso.', [{ field: 'email', message: 'Este e-mail já está em uso.' }]);

/** O hash da senha só serve para `hasPassword`: nunca sai daqui. */
function toDto(u: StaffRow): StaffUserDto {
  return {
    id: u.id,
    name: u.name,
    email: u.email ?? '',
    role: u.role as StaffRole,
    active: u.active,
    createdAt: u.createdAt.toISOString(),
    hasPassword: u.passwordHash !== null,
  };
}

/** O que a auditoria guarda de uma pessoa (sem hash, sem token). */
const auditView = (u: StaffRow) => ({ name: u.name, email: u.email, role: u.role, active: u.active });

export async function listStaffUsers(db: PrismaClient): Promise<StaffUserDto[]> {
  const rows = await db.user.findMany({ where: STAFF_WHERE, select: staffSelect, orderBy: [{ name: 'asc' }, { id: 'asc' }] });
  return rows.map(toDto);
}

/** Cria a pessoa SEM senha e já devolve o link para ela criar a própria. */
export async function createStaffUser(db: PrismaClient, body: unknown, actorId: string, now: Date): Promise<CreateStaffUserResponse> {
  const input = createStaffUserSchema.parse(body ?? {});
  // Inclui pilotos: e-mail é único no sistema inteiro e piloto não vira equipe por aqui.
  if (await db.user.findUnique({ where: { email: input.email }, select: { id: true } })) throw emailTaken();
  try {
    return await staffTransaction(db, async (tx) => {
      await lockStaff(tx);
      await assertActorIsOrganizer(tx, actorId);
      const user = await tx.user.create({ data: { ...input, passwordHash: null }, select: staffSelect });
      const link = await issueAccessLink(tx, user.id, actorId, now);
      await tx.auditLog.create({
        data: { entityType: 'user', entityId: user.id, action: 'user.create', after: auditView(user), userId: actorId },
      });
      return { user: toDto(user), ...link };
    });
  } catch (err) {
    // Corrida: dois cadastros com o mesmo e-mail ao mesmo tempo (o índice único decide).
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') throw emailTaken();
    throw err;
  }
}

/**
 * Transação das alterações da equipe. Se o Postgres abortar por conflito/deadlock com outra transação (P2034),
 * responde 409 pedindo para tentar de novo, em vez de 500.
 */
async function staffTransaction<T>(db: PrismaClient, fn: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T> {
  try {
    return await db.$transaction(fn);
  } catch (err) {
    if (isTransactionConflict(err)) {
      throw new AppError(409, 'TRY_AGAIN', 'Outra alteração aconteceu ao mesmo tempo. Tente de novo.');
    }
    throw err;
  }
}

/** Serializa as alterações da equipe (todas passam por aqui): a contagem de organizadores não muda no meio. */
async function lockStaff(tx: Prisma.TransactionClient): Promise<void> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('staff:organizers'))`;
}

/**
 * Já dentro do bloqueio: quem age continua organizador ativo? Pode ter sido rebaixado ou desativado por outro
 * organizador um instante antes (a sessão foi conferida antes do bloqueio). Vem depois das travas de negócio
 * para que dois organizadores se rebaixando ao mesmo tempo recebam LAST_ORGANIZER, que explica o que houve.
 */
async function assertActorIsOrganizer(tx: Prisma.TransactionClient, actorId: string): Promise<void> {
  const actor = await tx.user.findUnique({ where: { id: actorId }, select: { role: true, active: true } });
  if (!actor || !actor.active || actor.role !== 'ORGANIZER') {
    throw new AppError(403, 'FORBIDDEN', 'Seu perfil não tem permissão para esta ação.');
  }
}

async function findStaff(tx: Prisma.TransactionClient, id: string): Promise<StaffRow> {
  const user = await tx.user.findFirst({ where: { id, ...STAFF_WHERE }, select: staffSelect });
  if (!user) throw notFound();
  return user;
}

/** Tirar `target` de organizador ativo deixaria o sistema sem nenhum? */
async function assertNotLastOrganizer(tx: Prisma.TransactionClient, target: StaffRow): Promise<void> {
  if (target.role !== 'ORGANIZER' || !target.active) return;
  const others = await tx.user.count({ where: { role: 'ORGANIZER', active: true, id: { not: target.id } } });
  if (others === 0) throw lastOrganizer();
}

export async function updateStaffUser(db: PrismaClient, id: string, body: unknown, actorId: string): Promise<StaffUserDto> {
  const input = updateStaffUserSchema.parse(body ?? {});
  return staffTransaction(db, async (tx) => {
    await lockStaff(tx);
    const before = await findStaff(tx, id);
    const roleChanges = input.role !== undefined && input.role !== before.role;
    if (roleChanges && id === actorId) throw selfChange();
    if (roleChanges) await assertNotLastOrganizer(tx, before);
    await assertActorIsOrganizer(tx, actorId);

    const data = { ...(input.name !== undefined ? { name: input.name } : {}), ...(roleChanges ? { role: input.role } : {}) };
    if (!roleChanges && (input.name === undefined || input.name === before.name)) return toDto(before);
    const after = await tx.user.update({ where: { id }, data, select: staffSelect });
    await tx.auditLog.create({
      data: { entityType: 'user', entityId: id, action: 'user.update', before: auditView(before), after: auditView(after), userId: actorId },
    });
    return toDto(after);
  });
}

/** Desativa: encerra TODAS as sessões e invalida os links abertos. Já desativado: nada muda. */
export async function deactivateStaffUser(db: PrismaClient, id: string, actorId: string, now: Date): Promise<StaffUserDto> {
  return staffTransaction(db, async (tx) => {
    await lockStaff(tx);
    const before = await findStaff(tx, id);
    if (id === actorId) throw selfChange();
    if (!before.active) return toDto(before);
    await assertNotLastOrganizer(tx, before);
    await assertActorIsOrganizer(tx, actorId);

    const after = await tx.user.update({ where: { id }, data: { active: false }, select: staffSelect });
    const { count: sessionsClosed } = await tx.session.deleteMany({ where: { userId: id } });
    await revokeAccessLinks(tx, id, now);
    await tx.auditLog.create({
      data: {
        entityType: 'user',
        entityId: id,
        action: 'user.deactivate',
        before: auditView(before),
        after: { ...auditView(after), sessionsClosed },
        userId: actorId,
      },
    });
    return toDto(after);
  });
}

/** Reativa. A pessoa entra com a senha que já tinha (ou pede um link novo). Já ativo: nada muda. */
export async function reactivateStaffUser(db: PrismaClient, id: string, actorId: string): Promise<StaffUserDto> {
  return staffTransaction(db, async (tx) => {
    await lockStaff(tx);
    const before = await findStaff(tx, id);
    if (before.active) return toDto(before);
    await assertActorIsOrganizer(tx, actorId);
    const after = await tx.user.update({ where: { id }, data: { active: true }, select: staffSelect });
    await tx.auditLog.create({
      data: { entityType: 'user', entityId: id, action: 'user.reactivate', before: auditView(before), after: auditView(after), userId: actorId },
    });
    return toDto(after);
  });
}

/** "Gerar link de acesso": invalida os anteriores não usados. Só para pessoa ativa da equipe. */
export async function createStaffAccessLink(db: PrismaClient, id: string, actorId: string, now: Date): Promise<AccessLinkDto> {
  return staffTransaction(db, async (tx) => {
    await lockStaff(tx);
    await assertActorIsOrganizer(tx, actorId);
    const user = await findStaff(tx, id);
    if (!user.active) {
      throw new AppError(409, 'USER_DEACTIVATED', 'Esta pessoa está desativada. Reative antes de gerar um link.');
    }
    const link = await issueAccessLink(tx, id, actorId, now);
    // Só a validade: o token nunca vai para a auditoria.
    await tx.auditLog.create({
      data: { entityType: 'user', entityId: id, action: 'user.access_link', after: { expiresAt: link.expiresAt }, userId: actorId },
    });
    return link;
  });
}
