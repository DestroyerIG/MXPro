import type { PrismaClient, Role } from '@mxpro/db';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { hashSessionToken } from '../src/auth/session-token.ts';
import { updateStaffUser, deactivateStaffUser } from '../src/auth/staff-users.service.ts';
import { PASSWORD, SESSION_COOKIE, createUser, integrationApp, resetDb, testDb } from './db-helpers.ts';

const NOW = new Date('2026-12-08T12:00:00.000Z');
let db: PrismaClient;
let app: Awaited<ReturnType<typeof integrationApp>>;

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
  app = await integrationApp(db, {}, { now: () => NOW });
});

type Method = 'GET' | 'POST' | 'PATCH';

/** Cria a pessoa com senha, entra e devolve o id e uma função para chamar a API como ela. */
async function signIn(role: Role, email: string, name = 'Usuário de Teste') {
  const user = await createUser(db, { email, role, name });
  const login = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { email, password: PASSWORD } });
  const token = login.cookies.find((c) => c.name === SESSION_COOKIE)!.value;
  const call = (method: Method, url: string, payload?: object) =>
    app.inject({ method, url, cookies: { [SESSION_COOKIE]: token }, ...(payload ? { payload } : {}) });
  return { id: user.id, call };
}

const organizer = () => signIn('ORGANIZER', 'org@mxpro.test', 'Marina Duarte');

describe('GET /api/users', () => {
  it('lista só a equipe (sem pilotos), por nome, com hasPassword e sem hash', async () => {
    const org = await organizer();
    await createUser(db, { email: 'crono@mxpro.test', role: 'TIMEKEEPER', name: 'Carlos Crono' });
    await createUser(db, { email: 'piloto@mxpro.test', role: 'PILOT', name: 'Piloto Fulano' });
    await db.user.create({ data: { name: 'Ana Secretaria', email: 'ana@mxpro.test', role: 'SECRETARY', passwordHash: null } });

    const res = await org.call('GET', '/api/users');
    expect(res.statusCode).toBe(200);
    const users = res.json().users as Array<Record<string, unknown>>;
    expect(users.map((u) => u['name'])).toEqual(['Ana Secretaria', 'Carlos Crono', 'Marina Duarte']);
    expect(users[0]).toEqual({
      id: expect.any(String),
      name: 'Ana Secretaria',
      email: 'ana@mxpro.test',
      role: 'SECRETARY',
      active: true,
      createdAt: expect.any(String),
      hasPassword: false,
    });
    expect(users[1]!['hasPassword']).toBe(true);
    expect(res.body).not.toMatch(/passwordHash|argon2|Piloto Fulano/);
  });
});

describe('POST /api/users', () => {
  it('cria sem senha, devolve o token uma vez (48 h) e guarda só o hash', async () => {
    const org = await organizer();
    const res = await org.call('POST', '/api/users', { name: ' Ana Lima ', email: ' Ana@MXPRO.test ', role: 'SECRETARY' });
    expect(res.statusCode).toBe(201);
    const body = res.json();
    expect(body.user).toMatchObject({ name: 'Ana Lima', email: 'ana@mxpro.test', role: 'SECRETARY', active: true, hasPassword: false });
    expect(body.accessToken).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(body.expiresAt).toBe('2026-12-10T12:00:00.000Z');

    const user = await db.user.findUniqueOrThrow({ where: { email: 'ana@mxpro.test' } });
    expect(user.passwordHash).toBeNull();
    const [token] = await db.userAccessToken.findMany();
    expect(token).toMatchObject({ userId: user.id, createdById: org.id, usedAt: null, tokenHash: hashSessionToken(body.accessToken) });

    const list = await org.call('GET', '/api/users');
    expect(list.body).not.toContain(body.accessToken);
  });

  it('e-mail já usado (equipe ou piloto, sem diferenciar maiúsculas) → 409 EMAIL_TAKEN', async () => {
    const org = await organizer();
    await createUser(db, { email: 'piloto@mxpro.test', role: 'PILOT' });
    for (const email of ['ORG@mxpro.test', 'piloto@mxpro.test']) {
      const res = await org.call('POST', '/api/users', { name: 'Fulano', email, role: 'TIMEKEEPER' });
      expect(res.statusCode).toBe(409);
      expect(res.json()).toMatchObject({ code: 'EMAIL_TAKEN', message: 'Este e-mail já está em uso.' });
    }
    // O piloto continua piloto.
    expect((await db.user.findUniqueOrThrow({ where: { email: 'piloto@mxpro.test' } })).role).toBe('PILOT');
  });

  it('perfil de piloto ou dados inválidos → 400', async () => {
    const org = await organizer();
    const res = await org.call('POST', '/api/users', { name: 'Fulano', email: 'x@mxpro.test', role: 'PILOT' });
    expect(res.statusCode).toBe(400);
    expect(res.json().code).toBe('VALIDATION_ERROR');
  });
});

describe('PATCH /api/users/:id', () => {
  it('troca o perfil e o nome, com auditoria antes/depois', async () => {
    const org = await organizer();
    const crono = await createUser(db, { email: 'crono@mxpro.test', role: 'TIMEKEEPER', name: 'Carlos' });
    const res = await org.call('PATCH', `/api/users/${crono.id}`, { role: 'SECRETARY', name: 'Carlos Lima' });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ id: crono.id, role: 'SECRETARY', name: 'Carlos Lima' });
    const [audit] = await db.auditLog.findMany({ where: { action: 'user.update' } });
    expect(audit).toMatchObject({
      entityType: 'user',
      entityId: crono.id,
      userId: org.id,
      before: { role: 'TIMEKEEPER', name: 'Carlos' },
      after: { role: 'SECRETARY', name: 'Carlos Lima' },
    });
  });

  it('mudar o próprio perfil → 409 SELF_CHANGE; o próprio nome pode', async () => {
    const org = await organizer();
    const res = await org.call('PATCH', `/api/users/${org.id}`, { role: 'SECRETARY' });
    expect(res.statusCode).toBe(409);
    expect(res.json().code).toBe('SELF_CHANGE');
    expect((await org.call('PATCH', `/api/users/${org.id}`, { name: 'Marina D.' })).statusCode).toBe(200);
  });

  it('rebaixar outro organizador é permitido enquanto sobra um', async () => {
    const org = await organizer();
    const other = await createUser(db, { email: 'org2@mxpro.test', role: 'ORGANIZER' });
    const res = await org.call('PATCH', `/api/users/${other.id}`, { role: 'TIMEKEEPER' });
    expect(res.statusCode).toBe(200);
  });
});

describe('LAST_ORGANIZER (concorrência)', () => {
  async function twoOrganizers() {
    const a = await createUser(db, { email: 'a@mxpro.test', role: 'ORGANIZER' });
    const b = await createUser(db, { email: 'b@mxpro.test', role: 'ORGANIZER' });
    return { a: a.id, b: b.id };
  }
  const activeOrganizers = () => db.user.count({ where: { role: 'ORGANIZER', active: true } });
  const codes = (results: PromiseSettledResult<unknown>[]) =>
    results.map((r) => (r.status === 'fulfilled' ? 'ok' : (r.reason as { code: string }).code)).sort();

  it('dois organizadores se rebaixando ao mesmo tempo: um vale, o outro recebe LAST_ORGANIZER', async () => {
    const { a, b } = await twoOrganizers();
    const results = await Promise.allSettled([
      updateStaffUser(db, b, { role: 'SECRETARY' }, a),
      updateStaffUser(db, a, { role: 'SECRETARY' }, b),
    ]);
    expect(codes(results)).toEqual(['LAST_ORGANIZER', 'ok']);
    expect(await activeOrganizers()).toBe(1);
  });

  it('dois organizadores se desativando ao mesmo tempo: um vale, o outro recebe LAST_ORGANIZER', async () => {
    const { a, b } = await twoOrganizers();
    const results = await Promise.allSettled([deactivateStaffUser(db, b, a, NOW), deactivateStaffUser(db, a, b, NOW)]);
    expect(codes(results)).toEqual(['LAST_ORGANIZER', 'ok']);
    expect(await activeOrganizers()).toBe(1);
  });

  it('pela API ao mesmo tempo: sobra exatamente um organizador ativo', async () => {
    const a = await signIn('ORGANIZER', 'a@mxpro.test');
    const b = await signIn('ORGANIZER', 'b@mxpro.test');
    const [ra, rb] = await Promise.all([
      a.call('POST', `/api/users/${b.id}/deactivate`),
      b.call('PATCH', `/api/users/${a.id}`, { role: 'SECRETARY' }),
    ]);
    expect([ra.statusCode, rb.statusCode].filter((s) => s === 200)).toHaveLength(1);
    expect(await activeOrganizers()).toBe(1);
  });
});

describe('desativar e reativar', () => {
  it('desativar encerra todas as sessões, invalida links abertos e bloqueia o login', async () => {
    const org = await organizer();
    const crono = await signIn('TIMEKEEPER', 'crono@mxpro.test');
    await app.inject({ method: 'POST', url: '/api/auth/login', payload: { email: 'crono@mxpro.test', password: PASSWORD } });
    const link = (await org.call('POST', `/api/users/${crono.id}/access-link`)).json();
    expect(await db.session.count({ where: { userId: crono.id } })).toBe(2);

    const res = await org.call('POST', `/api/users/${crono.id}/deactivate`);
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ id: crono.id, active: false });
    expect(await db.session.count({ where: { userId: crono.id } })).toBe(0);
    expect((await crono.call('GET', '/api/auth/me')).statusCode).toBe(401);
    expect((await app.inject({ method: 'GET', url: `/api/access/${link.accessToken}` })).statusCode).toBe(404);
    const login = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { email: 'crono@mxpro.test', password: PASSWORD } });
    expect(login.json().code).toBe('USER_INACTIVE');

    const [audit] = await db.auditLog.findMany({ where: { action: 'user.deactivate' } });
    expect(audit).toMatchObject({ entityId: crono.id, userId: org.id, after: { active: false, sessionsClosed: 2 } });
  });

  it('desativar a si mesmo → 409 SELF_CHANGE', async () => {
    const org = await organizer();
    const res = await org.call('POST', `/api/users/${org.id}/deactivate`);
    expect(res.statusCode).toBe(409);
    expect(res.json().code).toBe('SELF_CHANGE');
  });

  it('reativar devolve o acesso com a senha que a pessoa já tinha', async () => {
    const org = await organizer();
    const sec = await createUser(db, { email: 'sec@mxpro.test', role: 'SECRETARY', active: false });
    const res = await org.call('POST', `/api/users/${sec.id}/reactivate`);
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ active: true, hasPassword: true });
    const login = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { email: 'sec@mxpro.test', password: PASSWORD } });
    expect(login.statusCode).toBe(200);
    expect(await db.auditLog.count({ where: { action: 'user.reactivate', entityId: sec.id } })).toBe(1);
  });
});

describe('POST /api/users/:id/access-link', () => {
  it('gerar um link novo invalida o anterior', async () => {
    const org = await organizer();
    const created = (await org.call('POST', '/api/users', { name: 'Ana', email: 'ana@mxpro.test', role: 'SECRETARY' })).json();
    const res = await org.call('POST', `/api/users/${created.user.id}/access-link`);
    expect(res.statusCode).toBe(201);
    const second = res.json();
    expect(second).toEqual({ accessToken: expect.stringMatching(/^[A-Za-z0-9_-]{43}$/), expiresAt: '2026-12-10T12:00:00.000Z' });
    expect((await app.inject({ method: 'GET', url: `/api/access/${created.accessToken}` })).statusCode).toBe(404);
    expect((await app.inject({ method: 'GET', url: `/api/access/${second.accessToken}` })).statusCode).toBe(200);
  });

  it('pessoa desativada → 409 USER_DEACTIVATED', async () => {
    const org = await organizer();
    const sec = await createUser(db, { email: 'sec@mxpro.test', role: 'SECRETARY', active: false });
    const res = await org.call('POST', `/api/users/${sec.id}/access-link`);
    expect(res.statusCode).toBe(409);
    expect(res.json()).toEqual({ code: 'USER_DEACTIVATED', message: 'Esta pessoa está desativada. Reative antes de gerar um link.' });
  });
});

describe('ids de piloto e perfis sem permissão', () => {
  it('rotas de equipe com id de piloto → 404, sem dados do piloto', async () => {
    const org = await organizer();
    const pilot = await createUser(db, { email: 'piloto@mxpro.test', role: 'PILOT', name: 'Piloto Fulano' });
    const calls = [
      org.call('PATCH', `/api/users/${pilot.id}`, { role: 'SECRETARY' }),
      org.call('POST', `/api/users/${pilot.id}/deactivate`),
      org.call('POST', `/api/users/${pilot.id}/reactivate`),
      org.call('POST', `/api/users/${pilot.id}/access-link`),
      org.call('PATCH', '/api/users/nao-e-uuid', { name: 'X' }),
    ];
    for (const res of await Promise.all(calls)) {
      expect(res.statusCode).toBe(404);
      expect(res.json()).toEqual({ code: 'USER_NOT_FOUND', message: 'Pessoa da equipe não encontrada.' });
    }
    expect(await db.user.findUniqueOrThrow({ where: { id: pilot.id } })).toMatchObject({ role: 'PILOT', active: true });
    expect(await db.userAccessToken.count()).toBe(0);
  });

  it.each(['SECRETARY', 'TIMEKEEPER', 'PILOT'] as const)('%s recebe 403 em todas as rotas de equipe', async (role) => {
    const someone = await signIn(role, 'alguem@mxpro.test');
    const target = await createUser(db, { email: 'sec@mxpro.test', role: 'SECRETARY' });
    const calls = [
      someone.call('GET', '/api/users'),
      someone.call('POST', '/api/users', { name: 'Ana', email: 'ana@mxpro.test', role: 'ORGANIZER' }),
      someone.call('PATCH', `/api/users/${target.id}`, { role: 'ORGANIZER' }),
      someone.call('POST', `/api/users/${target.id}/deactivate`),
      someone.call('POST', `/api/users/${target.id}/reactivate`),
      someone.call('POST', `/api/users/${target.id}/access-link`),
    ];
    for (const res of await Promise.all(calls)) expect(res.statusCode).toBe(403);
  });

  it('anônimo → 401', async () => {
    expect((await app.inject({ method: 'POST', url: '/api/users', payload: {} })).statusCode).toBe(401);
  });
});

describe('auditoria', () => {
  it('registra criação e link sem o token', async () => {
    const org = await organizer();
    const created = (await org.call('POST', '/api/users', { name: 'Ana', email: 'ana@mxpro.test', role: 'SECRETARY' })).json();
    const link = (await org.call('POST', `/api/users/${created.user.id}/access-link`)).json();
    const audits = await db.auditLog.findMany({ orderBy: { createdAt: 'asc' } });
    expect(audits.map((a) => a.action)).toEqual(['user.create', 'user.access_link']);
    expect(audits[0]!.after).toEqual({ name: 'Ana', email: 'ana@mxpro.test', role: 'SECRETARY', active: true });
    expect(audits[1]!.after).toEqual({ expiresAt: '2026-12-10T12:00:00.000Z' });
    const all = JSON.stringify(audits);
    for (const token of [created.accessToken, link.accessToken]) {
      expect(all).not.toContain(token);
      expect(all).not.toContain(hashSessionToken(token));
    }
  });
});
