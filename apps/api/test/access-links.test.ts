import type { PrismaClient } from '@mxpro/db';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { setPasswordWithAccessLink } from '../src/auth/access-links.service.ts';
import { generateSessionToken, hashSessionToken } from '../src/auth/session-token.ts';
import { deactivateStaffUser } from '../src/auth/staff-users.service.ts';
import { maskAccessToken } from '../src/routes/access.ts';
import { PASSWORD, SESSION_COOKIE, createUser, integrationApp, resetDb, testDb } from './db-helpers.ts';

const START = new Date('2026-12-08T12:00:00.000Z');
const INVALID = {
  code: 'ACCESS_LINK_INVALID',
  message: 'Este link é inválido, já foi usado ou venceu. Peça um novo ao organizador.',
};

let db: PrismaClient;
let app: Awaited<ReturnType<typeof integrationApp>>;
let clock: Date;

beforeAll(() => {
  db = testDb();
});
afterAll(async () => {
  await app?.close();
  await db.$disconnect();
});
beforeEach(async () => {
  await app?.close();
  await resetDb(db);
  clock = START;
  app = await integrationApp(db, {}, { now: () => clock });
});

async function orgCookie(): Promise<string> {
  await createUser(db, { email: 'org@mxpro.test', role: 'ORGANIZER', name: 'Marina Duarte' });
  const login = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { email: 'org@mxpro.test', password: PASSWORD } });
  return login.cookies.find((c) => c.name === SESSION_COOKIE)!.value;
}

/** O organizador cadastra a Ana e devolve o token do link. */
async function newMemberToken(cookie?: string): Promise<{ token: string; userId: string }> {
  const res = await app.inject({
    method: 'POST',
    url: '/api/users',
    cookies: { [SESSION_COOKIE]: cookie ?? (await orgCookie()) },
    payload: { name: 'Ana Lima', email: 'ana@mxpro.test', role: 'SECRETARY' },
  });
  const body = res.json();
  return { token: body.accessToken, userId: body.user.id };
}

const info = (token: string) => app.inject({ method: 'GET', url: `/api/access/${token}` });
const setPassword = (token: string, password: unknown) =>
  app.inject({ method: 'POST', url: `/api/access/${token}`, payload: { password } });
const login = (email: string, password: string) =>
  app.inject({ method: 'POST', url: '/api/auth/login', payload: { email, password } });

describe('GET /api/access/:token', () => {
  it('link válido: nome e e-mail, sem cache', async () => {
    const { token } = await newMemberToken();
    const res = await info(token);
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ name: 'Ana Lima', email: 'ana@mxpro.test' });
    expect(res.headers['cache-control']).toBe('no-store');
  });

  it('vencido (48 h), usado, de pessoa desativada, inexistente ou malformado: mesma 404', async () => {
    const { token } = await newMemberToken();
    clock = new Date(START.getTime() + 48 * 3_600_000);
    expect((await info(token)).json()).toEqual(INVALID);
    clock = START;
    expect((await info(token)).statusCode).toBe(200);

    expect((await setPassword(token, 'senha-nova-123')).statusCode).toBe(204);
    const used = await info(token);

    const other = await createUser(db, { email: 'crono@mxpro.test', role: 'TIMEKEEPER' });
    const otherToken = generateSessionToken();
    await db.userAccessToken.create({
      data: { userId: other.id, tokenHash: hashSessionToken(otherToken), expiresAt: new Date(START.getTime() + 3_600_000) },
    });
    await db.user.update({ where: { id: other.id }, data: { active: false } });

    for (const res of [used, await info(otherToken), await info(generateSessionToken()), await info('curto')]) {
      expect(res.statusCode).toBe(404);
      expect(res.json()).toEqual(INVALID);
    }
  });

  it('link de piloto nunca vale (só equipe)', async () => {
    const pilot = await createUser(db, { email: 'piloto@mxpro.test', role: 'PILOT' });
    const token = generateSessionToken();
    await db.userAccessToken.create({
      data: { userId: pilot.id, tokenHash: hashSessionToken(token), expiresAt: new Date(START.getTime() + 3_600_000) },
    });
    expect((await info(token)).json()).toEqual(INVALID);
    expect((await setPassword(token, 'senha-nova-123')).statusCode).toBe(404);
  });
});

describe('POST /api/access/:token', () => {
  it('senha curta → 400 com a mensagem da senha do piloto; o link continua valendo', async () => {
    const { token } = await newMemberToken();
    const res = await setPassword(token, 'curta');
    expect(res.statusCode).toBe(400);
    expect(res.json().details).toEqual([{ field: 'password', message: 'Use pelo menos 8 caracteres na senha.' }]);
    expect((await info(token)).statusCode).toBe(200);
  });

  it('cria a senha: login passa a funcionar e o link não vale de novo', async () => {
    const { token, userId } = await newMemberToken();
    expect((await login('ana@mxpro.test', 'senha-nova-123')).statusCode).toBe(401);

    expect((await setPassword(token, 'senha-nova-123')).statusCode).toBe(204);
    expect((await login('ana@mxpro.test', 'senha-nova-123')).statusCode).toBe(200);
    expect((await setPassword(token, 'outra-senha-456')).json()).toEqual(INVALID);

    const audits = await db.auditLog.findMany({ where: { action: 'user.password_set' } });
    expect(audits).toHaveLength(1);
    expect(audits[0]).toMatchObject({ entityId: userId, userId, after: { via: 'access_link' } });
    const user = await db.user.findUniqueOrThrow({ where: { id: userId } });
    const all = JSON.stringify(await db.auditLog.findMany());
    for (const secret of ['senha-nova-123', user.passwordHash!, token]) expect(all).not.toContain(secret);
  });

  it('trocar a senha pelo link encerra as sessões abertas', async () => {
    const cookie = await orgCookie();
    const crono = await createUser(db, { email: 'crono@mxpro.test', role: 'TIMEKEEPER' });
    const old = (await login('crono@mxpro.test', PASSWORD)).cookies.find((c) => c.name === SESSION_COOKIE)!.value;
    const link = await app.inject({ method: 'POST', url: `/api/users/${crono.id}/access-link`, cookies: { [SESSION_COOKIE]: cookie } });

    expect((await setPassword(link.json().accessToken, 'senha-nova-123')).statusCode).toBe(204);
    expect(await db.session.count({ where: { userId: crono.id } })).toBe(0);
    expect((await app.inject({ method: 'GET', url: '/api/auth/me', cookies: { [SESSION_COOKIE]: old } })).statusCode).toBe(401);
    expect((await login('crono@mxpro.test', PASSWORD)).statusCode).toBe(401);
    expect((await login('crono@mxpro.test', 'senha-nova-123')).statusCode).toBe(200);
  });

  it('uso simultâneo do mesmo token: um 204, o outro 404', async () => {
    const { token, userId } = await newMemberToken();
    const results = await Promise.all([setPassword(token, 'senha-um-1234'), setPassword(token, 'senha-dois-1234')]);
    expect(results.map((r) => r.statusCode).sort()).toEqual([204, 404]);
    expect(await db.auditLog.count({ where: { action: 'user.password_set', entityId: userId } })).toBe(1);
    const winner = results[0]!.statusCode === 204 ? 'senha-um-1234' : 'senha-dois-1234';
    expect((await login('ana@mxpro.test', winner)).statusCode).toBe(200);
  });

  it('limite de ~10 tentativas por minuto por IP', async () => {
    const statuses: number[] = [];
    for (let i = 0; i < 11; i++) statuses.push((await info(generateSessionToken())).statusCode);
    expect(statuses.slice(0, 10).every((s) => s === 404)).toBe(true);
    expect(statuses[10]).toBe(429);
  });
});

describe('desativar × criar senha ao mesmo tempo (ordem das travas)', () => {
  /** Espera até alguma consulta estar parada esperando um lock de linha (a de setPassword). */
  async function waitForLockWait(): Promise<void> {
    for (let i = 0; i < 100; i++) {
      const rows = await db.$queryRaw<unknown[]>`
        SELECT 1 FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'`;
      if (rows.length > 0) return;
      await new Promise((r) => setTimeout(r, 50));
    }
    throw new Error('setPassword não chegou a esperar o lock do usuário');
  }

  it('com a linha do usuário travada pela desativação, criar senha espera sem travar o token (sem deadlock) e dá 404', async () => {
    const { token, userId } = await newMemberToken();
    let pending: Promise<void> | undefined;
    await db.$transaction(
      async (tx) => {
        // Mesma ordem da desativação: trava a pessoa…
        await tx.$queryRaw`SELECT 1 FROM "users" WHERE "id" = ${userId}::uuid FOR UPDATE`;
        pending = setPasswordWithAccessLink(db, token, { password: 'senha-nova-123' }, START);
        pending.catch(() => undefined);
        await waitForLockWait();
        // Enquanto espera a pessoa, criar senha não segura o token (NOWAIT falharia se segurasse).
        await db.$queryRaw`SELECT 1 FROM "user_access_tokens" WHERE "user_id" = ${userId}::uuid FOR UPDATE NOWAIT`;
        // …e depois os links. Se criar senha já tivesse travado o token, isto esperaria por ela: deadlock.
        const revoked = await tx.userAccessToken.updateMany({ where: { userId, usedAt: null }, data: { usedAt: START } });
        expect(revoked.count).toBe(1);
        await tx.user.update({ where: { id: userId }, data: { active: false } });
      },
      { timeout: 15_000 },
    );
    await expect(pending).rejects.toMatchObject({ code: 'ACCESS_LINK_INVALID' });
    expect((await db.user.findUniqueOrThrow({ where: { id: userId } })).passwordHash).toBeNull();
  });

  it('"Gerar link de acesso" durante a criação da senha: o INSERT do token novo não espera (sem ciclo) e o link antigo dá 404', async () => {
    const cookie = await orgCookie();
    const org = await db.user.findUniqueOrThrow({ where: { email: 'org@mxpro.test' } });
    const { token, userId } = await newMemberToken(cookie);
    let pending: Promise<void> | undefined;
    await db.$transaction(
      async (tx) => {
        // Mesmo começo de "Gerar link de acesso": trava os tokens abertos da pessoa.
        await tx.userAccessToken.updateMany({ where: { userId, usedAt: null }, data: { usedAt: START } });
        pending = setPasswordWithAccessLink(db, token, { password: 'senha-nova-123' }, START);
        pending.catch(() => undefined);
        // Criar senha trava a pessoa e fica esperando o token.
        await waitForLockWait();
        // INSERT do token novo (FK → FOR KEY SHARE na pessoa). Com FOR UPDATE na pessoa isto esperaria: deadlock.
        // lock_timeout abaixo do deadlock_timeout (1 s): se esperasse, falharia aqui, antes de o detector de
        // deadlock abortar a criação da senha (o que esconderia o ciclo).
        await tx.$executeRaw`SET LOCAL lock_timeout = '300ms'`;
        await tx.userAccessToken.create({
          data: { userId, tokenHash: hashSessionToken(generateSessionToken()), expiresAt: new Date(START.getTime() + 3_600_000), createdById: org.id },
        });
      },
      { timeout: 15_000 },
    );
    await expect(pending).rejects.toMatchObject({ code: 'ACCESS_LINK_INVALID' });
    expect((await db.user.findUniqueOrThrow({ where: { id: userId } })).passwordHash).toBeNull();
  });

  it('corridas repetidas: nunca erro inesperado; ou a senha é criada antes, ou o link vira inválido', async () => {
    const org = await createUser(db, { email: 'org@mxpro.test', role: 'ORGANIZER' });
    for (let i = 0; i < 12; i++) {
      const user = await createUser(db, { email: `p${i}@mxpro.test`, role: 'SECRETARY' });
      const token = generateSessionToken();
      await db.userAccessToken.create({
        data: { userId: user.id, tokenHash: hashSessionToken(token), expiresAt: new Date(START.getTime() + 3_600_000) },
      });
      const [setPw, deactivate] = await Promise.allSettled([
        setPasswordWithAccessLink(db, token, { password: 'senha-nova-123' }, START),
        new Promise((r) => setTimeout(r, i * 4)).then(() => deactivateStaffUser(db, user.id, org.id, START)),
      ]);
      expect(deactivate.status).toBe('fulfilled');
      if (setPw.status === 'rejected') expect(setPw.reason).toMatchObject({ code: 'ACCESS_LINK_INVALID' });
      expect(await db.session.count({ where: { userId: user.id } })).toBe(0);
      expect((await db.user.findUniqueOrThrow({ where: { id: user.id } })).active).toBe(false);
    }
  });
});

describe('maskAccessToken', () => {
  it('tira o token da URL que vai para o log', () => {
    expect(maskAccessToken('/api/access/abcDEF_-123?x=1')).toBe('/api/access/***?x=1');
    expect(maskAccessToken('/api/users')).toBe('/api/users');
  });
});
