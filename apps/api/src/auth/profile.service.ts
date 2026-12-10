import { hash, verify } from '@node-rs/argon2';
import {
  type PilotProfileDto,
  changePasswordSchema,
  updatePilotProfileSchema,
} from '@mxpro/shared';
import type { PrismaClient } from '@mxpro/db';
import { fieldError } from '../events/event-guard.ts';
import { hashSessionToken } from './session-token.ts';

/** "Meu perfil" do piloto: sempre o usuário da sessão (nenhuma rota recebe id). */
export async function getPilotProfile(db: PrismaClient, userId: string): Promise<PilotProfileDto> {
  return db.user.findUniqueOrThrow({ where: { id: userId }, select: { name: true, email: true, whatsapp: true } });
}

/** Nome e WhatsApp. Auditado (antes/depois): a equipe usa o WhatsApp para cobrar diferença de valor. */
export async function updatePilotProfile(db: PrismaClient, userId: string, body: unknown): Promise<PilotProfileDto> {
  const input = updatePilotProfileSchema.parse(body ?? {});
  return db.$transaction(async (tx) => {
    const before = await tx.user.findUniqueOrThrow({ where: { id: userId }, select: { name: true, whatsapp: true } });
    const after = await tx.user.update({
      where: { id: userId },
      data: { name: input.name, whatsapp: input.whatsapp },
      select: { name: true, email: true, whatsapp: true },
    });
    if (before.name !== after.name || before.whatsapp !== after.whatsapp) {
      await tx.auditLog.create({
        data: {
          entityType: 'user',
          entityId: userId,
          action: 'user.profile_update',
          before,
          after: { name: after.name, whatsapp: after.whatsapp },
          userId,
        },
      });
    }
    return after;
  });
}

/**
 * Troca de senha pela própria pessoa logada: confere a senha atual, grava a nova e encerra as OUTRAS sessões
 * (outro aparelho logado com a senha antiga sai); a sessão de onde a troca foi feita continua.
 */
export async function changePassword(db: PrismaClient, userId: string, sessionToken: string, body: unknown): Promise<void> {
  const { currentPassword, newPassword } = changePasswordSchema.parse(body ?? {});
  const user = await db.user.findUniqueOrThrow({ where: { id: userId }, select: { passwordHash: true } });
  if (!user.passwordHash || !(await verify(user.passwordHash, currentPassword))) {
    throw fieldError('currentPassword', 'Senha atual incorreta.');
  }
  const passwordHash = await hash(newPassword);
  await db.$transaction(async (tx) => {
    await tx.user.update({ where: { id: userId }, data: { passwordHash } });
    await tx.session.deleteMany({ where: { userId, id: { not: hashSessionToken(sessionToken) } } });
    // Nunca a senha nem o hash: só o fato.
    await tx.auditLog.create({ data: { entityType: 'user', entityId: userId, action: 'user.password_set', after: { via: 'self' }, userId } });
  });
}
