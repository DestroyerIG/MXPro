import type { PrismaClient } from '@mxpro/db';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { PASSWORD, SESSION_COOKIE, actingAs, createUser, integrationApp, resetDb, testDb } from './db-helpers.ts';

/** "Meu perfil" do piloto (nome e WhatsApp) e troca de senha pela própria pessoa. Banco real. */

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
  app = await integrationApp(db);
});

async function login(email: string, password = PASSWORD) {
  const res = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { email, password } });
  return res.cookies.find((c) => c.name === SESSION_COOKIE)?.value;
}
const as = (cookie: string) => (method: 'GET' | 'PATCH' | 'POST', url: string, payload?: object) =>
  app.inject({ method, url, cookies: { [SESSION_COOKIE]: cookie }, ...(payload ? { payload } : {}) });

async function pilot() {
  const user = await createUser(db, { email: 'rafael@mxpro.test', role: 'PILOT', name: 'Rafael Menezes' });
  return { user, call: as((await login('rafael@mxpro.test'))!) };
}

describe('meu perfil', () => {
  it('mostra nome, e-mail e WhatsApp do próprio piloto', async () => {
    const { user, call } = await pilot();
    await db.user.update({ where: { id: user.id }, data: { whatsapp: '5583999990000' } });
    const res = await call('GET', '/api/me/profile');
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ name: 'Rafael Menezes', email: 'rafael@mxpro.test', whatsapp: '5583999990000' });
  });

  it('altera nome e WhatsApp (normalizado), com auditoria do antes e depois', async () => {
    const { user, call } = await pilot();
    const res = await call('PATCH', '/api/me/profile', { name: 'Rafael Menezes Silva', whatsapp: '(83) 98888-1111' });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ name: 'Rafael Menezes Silva', email: 'rafael@mxpro.test', whatsapp: '5583988881111' });
    const audit = await db.auditLog.findFirstOrThrow({ where: { action: 'user.profile_update' } });
    expect(audit).toMatchObject({
      entityId: user.id,
      userId: user.id,
      before: { name: 'Rafael Menezes', whatsapp: null },
      after: { name: 'Rafael Menezes Silva', whatsapp: '5583988881111' },
    });
    // A sessão mostra o nome novo.
    expect((await call('GET', '/api/auth/me')).json().user.name).toBe('Rafael Menezes Silva');
  });

  it('WhatsApp inválido ou nome sem sobrenome: 400 no campo, nada muda', async () => {
    const { user, call } = await pilot();
    const res = await call('PATCH', '/api/me/profile', { name: 'Rafael', whatsapp: '123' });
    expect(res.statusCode).toBe(400);
    expect(res.json().details.map((d: { field: string }) => d.field)).toEqual(['name', 'whatsapp']);
    expect((await db.user.findUniqueOrThrow({ where: { id: user.id } })).name).toBe('Rafael Menezes');
  });

  it('só piloto: a equipe não usa esta rota; sem login, 401', async () => {
    const sec = await actingAs(app, db, 'SECRETARY');
    expect((await sec('GET', '/api/me/profile')).statusCode).toBe(403);
    expect((await app.inject({ method: 'PATCH', url: '/api/me/profile', payload: {} })).statusCode).toBe(401);
  });
});

describe('troca de senha', () => {
  it('com a senha atual: troca, a sessão atual continua e as outras saem', async () => {
    const { user, call } = await pilot();
    const other = as((await login('rafael@mxpro.test'))!);
    const res = await call('POST', '/api/auth/password', { currentPassword: PASSWORD, newPassword: 'senha-nova-456' });
    expect(res.statusCode).toBe(204);
    expect((await call('GET', '/api/auth/me')).statusCode).toBe(200);
    expect((await other('GET', '/api/auth/me')).statusCode).toBe(401);
    expect(await login('rafael@mxpro.test')).toBeUndefined();
    expect(await login('rafael@mxpro.test', 'senha-nova-456')).toBeDefined();
    expect(await db.auditLog.count({ where: { entityId: user.id, action: 'user.password_set' } })).toBe(1);
  });

  it('senha atual errada: 400 no campo e a senha não muda', async () => {
    const { call } = await pilot();
    const res = await call('POST', '/api/auth/password', { currentPassword: 'errada-123', newPassword: 'senha-nova-456' });
    expect(res.statusCode).toBe(400);
    expect(res.json().details).toEqual([{ field: 'currentPassword', message: 'Senha atual incorreta.' }]);
    expect(await login('rafael@mxpro.test')).toBeDefined();
  });

  it('sem login: 401', async () => {
    const res = await app.inject({ method: 'POST', url: '/api/auth/password', payload: { currentPassword: 'a', newPassword: 'senha-nova-456' } });
    expect(res.statusCode).toBe(401);
  });
});
