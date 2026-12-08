import { hash } from '@node-rs/argon2';
import { Prisma, type PrismaClient } from '@mxpro/db';
import {
  ACCESS_LINK_TTL_HOURS,
  type AccessLinkDto,
  type AccessLinkInfoDto,
  STAFF_ROLES,
  setPasswordSchema,
} from '@mxpro/shared';
import { AppError } from '../errors.ts';
import { generateSessionToken, hashSessionToken } from './session-token.ts';

/**
 * Link de acesso de uso único: a pessoa da equipe cria (ou troca) a própria senha sem que o organizador
 * a veja. O token segue o mesmo padrão do token de sessão (32 bytes aleatórios em base64url, só o
 * SHA-256 no banco) e aparece uma única vez, na resposta que o gera.
 */

const ACCESS_LINK_TTL_MS = ACCESS_LINK_TTL_HOURS * 60 * 60_000;

/** 32 bytes em base64url = 43 caracteres. Qualquer outra coisa nem chega ao banco. */
const TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;

/** Mesma resposta para inexistente, usado, vencido e usuário desativado: não revela qual é o caso. */
export const invalidAccessLink = () =>
  new AppError(404, 'ACCESS_LINK_INVALID', 'Este link é inválido, já foi usado ou venceu. Peça um novo ao organizador.');

/** Condição de "link ainda vale" (sem o hash). Usada na leitura e no update condicional. */
function usableWhere(now: Date) {
  return {
    usedAt: null,
    expiresAt: { gt: now },
    user: { active: true, role: { in: [...STAFF_ROLES] } },
  } satisfies Prisma.UserAccessTokenWhereInput;
}

/** O Postgres abortou a transação por conflito de escrita ou deadlock (Prisma P2034). */
export function isTransactionConflict(err: unknown): boolean {
  return err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2034';
}

function tokenHashOf(token: string): string {
  if (!TOKEN_PATTERN.test(token)) throw invalidAccessLink();
  return hashSessionToken(token);
}

/**
 * Gera um link novo para o usuário, invalidando os anteriores ainda não usados (marcados como usados).
 * Roda dentro da transação de quem chama (criar membro ou "Gerar link de acesso").
 */
export async function issueAccessLink(
  tx: Prisma.TransactionClient,
  userId: string,
  createdById: string,
  now: Date,
): Promise<AccessLinkDto> {
  await tx.userAccessToken.updateMany({ where: { userId, usedAt: null }, data: { usedAt: now } });
  const accessToken = generateSessionToken();
  const expiresAt = new Date(now.getTime() + ACCESS_LINK_TTL_MS);
  await tx.userAccessToken.create({
    data: { userId, tokenHash: hashSessionToken(accessToken), expiresAt, createdById, createdAt: now },
  });
  return { accessToken, expiresAt: expiresAt.toISOString() };
}

/** Invalida os links abertos (desativação). */
export async function revokeAccessLinks(tx: Prisma.TransactionClient, userId: string, now: Date): Promise<void> {
  await tx.userAccessToken.updateMany({ where: { userId, usedAt: null }, data: { usedAt: now } });
}

/** GET /api/access/:token: nome e e-mail para a página "Criar senha". */
export async function getAccessLinkInfo(db: PrismaClient, token: string, now: Date): Promise<AccessLinkInfoDto> {
  const row = await db.userAccessToken.findFirst({
    where: { tokenHash: tokenHashOf(token), ...usableWhere(now) },
    select: { user: { select: { name: true, email: true } } },
  });
  if (!row) throw invalidAccessLink();
  return { name: row.user.name, email: row.user.email ?? '' };
}

/**
 * POST /api/access/:token: grava a senha, marca o link como usado e encerra as sessões abertas.
 *
 * Ordem das travas (igual à da desativação, que trava o usuário e depois os links): primeiro a linha do
 * usuário (`FOR NO KEY UPDATE`), depois o token. Ordens opostas fariam "Desativar" e "Criar senha" simultâneos
 * se travarem (deadlock). `NO KEY` (e não `FOR UPDATE`): não bloqueia o `FOR KEY SHARE` das chaves estrangeiras,
 * então "Gerar link de acesso" (que trava os tokens e INSERE um novo apontando para a pessoa) não forma ciclo
 * com esta transação; contra a desativação continua serializado (o UPDATE dela também é NO KEY UPDATE).
 * Se a pessoa foi desativada enquanto esperávamos, o `FOR NO KEY UPDATE` relê a linha e
 * não a devolve → mesma 404.
 *
 * Uso concorrente do mesmo token: o UPDATE condicional (`used_at IS NULL`) só acerta uma linha em uma das
 * transações → um 204, o outro 404.
 */
export async function setPasswordWithAccessLink(db: PrismaClient, token: string, body: unknown, now: Date): Promise<void> {
  const { password } = setPasswordSchema.parse(body ?? {});
  const tokenHash = tokenHashOf(token);

  // Confere antes de gastar o argon2 (caro) com link que não vale. A garantia de verdade é a transação abaixo.
  const found = await db.userAccessToken.findFirst({ where: { tokenHash, ...usableWhere(now) }, select: { userId: true } });
  if (!found) throw invalidAccessLink();
  const passwordHash = await hash(password);

  try {
    await db.$transaction(async (tx) => {
      const locked = await tx.$queryRaw<unknown[]>`
        SELECT 1 FROM "users"
        WHERE "id" = ${found.userId}::uuid AND "active" AND "role"::text IN (${Prisma.join([...STAFF_ROLES])})
        FOR NO KEY UPDATE`;
      if (locked.length !== 1) throw invalidAccessLink();
      const { count } = await tx.userAccessToken.updateMany({
        where: { tokenHash, userId: found.userId, usedAt: null, expiresAt: { gt: now } },
        data: { usedAt: now },
      });
      if (count !== 1) throw invalidAccessLink();
      await tx.user.update({ where: { id: found.userId }, data: { passwordHash } });
      // Senha nova = quem estava logado com a antiga sai (ex.: aparelho perdido, "esqueci a senha").
      await tx.session.deleteMany({ where: { userId: found.userId } });
      // Nunca a senha nem o hash: só o fato.
      await tx.auditLog.create({
        data: { entityType: 'user', entityId: found.userId, action: 'user.password_set', after: { via: 'access_link' }, userId: found.userId },
      });
    });
  } catch (err) {
    // Corrida perdida com outra transação: a pessoa vê a mesma mensagem de link inválido.
    // Premissa: hoje só disputam estas linhas a desativação e "Gerar link de acesso", e as duas de fato
    // invalidam o link. Se outra transação passar a disputar usuário/token, rever este mapeamento.
    if (isTransactionConflict(err)) throw invalidAccessLink();
    throw err;
  }
}
