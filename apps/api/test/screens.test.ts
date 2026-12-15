import type { PrismaClient } from '@mxpro/db';
import type { ScreenDto } from '@mxpro/shared';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { MusicStorage } from '../src/music/music-storage.ts';
import { actingAs, integrationApp, resetDb, testDb } from './db-helpers.ts';

/** Telões por código de pareamento (ADR 0013). Banco real; o relógio da API é controlado pelo teste. */

let db: PrismaClient;
let app: Awaited<ReturnType<typeof integrationApp>>;
let now: Date;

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
  now = new Date('2099-03-13T12:00:00.000Z');
  app = await integrationApp(db, {}, { now: () => now });
});

const later = (ms: number) => (now = new Date(now.getTime() + ms));

async function event(status: 'PUBLISHED' | 'DRAFT' = 'PUBLISHED', name = 'Copa Verão – Etapa 2') {
  const ev = await db.event.create({
    data: { name, startDate: new Date('2099-03-13'), endDate: new Date('2099-03-13'), venue: 'Pista', city: 'Lages', state: 'SC', status },
  });
  const mx2 = await db.category.create({ data: { name: `MX2 ${Math.random().toString(36).slice(2, 6)}` } });
  await db.eventCategory.create({ data: { eventId: ev.id, categoryId: mx2.id, modality: 'MOTOCROSS', entryFeeCents: 15000 } });
  return { ev, mx2 };
}

async function newScreen() {
  const res = await app.inject({ method: 'POST', url: '/api/public/screens' });
  expect(res.statusCode).toBe(201);
  return res.json() as { token: string; code: string; expiresAt: string };
}
const stateOf = (token: string) => app.inject({ method: 'GET', url: '/api/public/screens/me', headers: { 'x-screen-token': token } });

describe('TV sem login', () => {
  it('pede um código de 4 números que vale 10 minutos; no banco fica só o hash do token', async () => {
    const tv = await newScreen();
    expect(tv.code).toMatch(/^\d{4}$/);
    expect(tv.token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(tv.expiresAt).toBe('2099-03-13T12:10:00.000Z');
    const row = await db.screen.findFirstOrThrow();
    expect(row.tokenHash).not.toContain(tv.token);
    expect((await stateOf(tv.token)).json()).toEqual({ status: 'PENDING', code: tv.code, expiresAt: tv.expiresAt });
  });

  it('código vencido ou token desconhecido: 404 (a TV pede outro código)', async () => {
    const tv = await newScreen();
    later(10 * 60_000);
    expect((await stateOf(tv.token)).json().code).toBe('SCREEN_NOT_FOUND');
    expect((await stateOf('x'.repeat(43))).statusCode).toBe(404);
    expect((await app.inject({ method: 'GET', url: '/api/public/screens/me' })).statusCode).toBe(404);
    // O próximo pedido de código apaga os vencidos.
    await newScreen();
    expect(await db.screen.count()).toBe(1);
  });
});

describe('conectar pelo painel', () => {
  it('a secretaria digita o código, dá nome e escolhe evento e categoria; a TV passa a mostrar o telão', async () => {
    const { ev, mx2 } = await event();
    const tv = await newScreen();
    const sec = await actingAs(app, db, 'SECRETARY');
    const res = await sec('POST', '/api/screens/pair', { code: tv.code, name: '  TV da largada ', eventId: ev.id, categoryId: mx2.id });
    expect(res.statusCode).toBe(201);
    expect(res.json()).toMatchObject({ name: 'TV da largada', eventId: ev.id, eventName: ev.name, categoryId: mx2.id, categoryName: mx2.name, online: true });

    expect((await stateOf(tv.token)).json()).toEqual({ status: 'PAIRED', name: 'TV da largada', eventId: ev.id, categoryId: mx2.id });
    const audit = await db.auditLog.findFirstOrThrow({ where: { action: 'screen.pair' } });
    expect(audit).toMatchObject({ entityType: 'screen', after: { name: 'TV da largada', eventId: ev.id, categoryId: mx2.id } });
    // O código saiu de uso: não conecta outra vez.
    const again = await sec('POST', '/api/screens/pair', { code: tv.code, name: 'Outra', eventId: ev.id, categoryId: null });
    expect(again.json().details).toEqual([{ field: 'code', message: 'Código não encontrado ou vencido. Confira os números na TV.' }]);
  });

  it('código errado ou vencido, evento em rascunho e categoria de fora: erro no campo, nada muda', async () => {
    const { ev, mx2 } = await event();
    const draft = await event('DRAFT', 'Rascunho');
    const tv = await newScreen();
    const org = await actingAs(app, db, 'ORGANIZER');
    const field = async (body: object) => (await org('POST', '/api/screens/pair', { name: 'TV', categoryId: null, ...body })).json().details;

    const wrong = tv.code === '0000' ? '0001' : '0000';
    expect(await field({ code: wrong, eventId: ev.id })).toEqual([{ field: 'code', message: expect.stringContaining('não encontrado') }]);
    expect(await field({ code: tv.code, eventId: draft.ev.id })).toEqual([{ field: 'eventId', message: 'Publique o evento antes de mostrá-lo no telão.' }]);
    expect(await field({ code: tv.code, eventId: ev.id, categoryId: draft.mx2.id })).toEqual([{ field: 'categoryId', message: 'Esta categoria não está no evento.' }]);
    expect(await field({ code: '12a', eventId: ev.id, name: '' })).toEqual([
      { field: 'code', message: 'Digite os 4 números que aparecem na TV.' },
      { field: 'name', message: 'Dê um nome para a TV (ex.: TV da largada).' },
    ]);
    later(10 * 60_000);
    expect(await field({ code: tv.code, eventId: ev.id, categoryId: mx2.id })).toEqual([{ field: 'code', message: expect.stringContaining('vencido') }]);
    expect(await db.screen.count({ where: { pairedAt: { not: null } } })).toBe(0);
  });

  it('só a equipe do painel: cronometrista e piloto 403, sem login 401', async () => {
    const tk = await actingAs(app, db, 'TIMEKEEPER');
    expect((await tk('GET', '/api/screens')).statusCode).toBe(403);
    const pilot = await actingAs(app, db, 'PILOT');
    expect((await pilot('POST', '/api/screens/pair', {})).statusCode).toBe(403);
    expect((await app.inject({ method: 'GET', url: '/api/screens' })).statusCode).toBe(401);
  });
});

describe('TVs conectadas', () => {
  async function paired() {
    const { ev, mx2 } = await event();
    const tv = await newScreen();
    const org = await actingAs(app, db, 'ORGANIZER');
    const screen = (await org('POST', '/api/screens/pair', { code: tv.code, name: 'TV do box', eventId: ev.id, categoryId: null })).json();
    return { ev, mx2, tv, org, screen };
  }

  it('lista com "conectada" enquanto a TV pergunta; sem perguntar há mais de 45 s, sem sinal', async () => {
    const { org, tv, ev } = await paired();
    expect((await org('GET', '/api/screens')).json().screens).toEqual([
      expect.objectContaining({ name: 'TV do box', eventName: ev.name, categoryId: null, categoryName: null, online: true }),
    ]);
    later(46_000);
    expect((await org('GET', '/api/screens')).json().screens[0].online).toBe(false);
    await stateOf(tv.token);
    expect((await org('GET', '/api/screens')).json().screens[0].online).toBe(true);
  });

  it('troca evento e categoria à distância (auditado); a TV vê na próxima pergunta', async () => {
    const { org, tv, screen, mx2 } = await paired();
    const other = await event('PUBLISHED', 'Copa Inverno');
    const res = await org('PATCH', `/api/screens/${screen.id}`, { name: 'TV do box', eventId: other.ev.id, categoryId: other.mx2.id });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ eventName: 'Copa Inverno', categoryName: other.mx2.name });
    expect((await stateOf(tv.token)).json()).toMatchObject({ eventId: other.ev.id, categoryId: other.mx2.id });
    expect(await db.auditLog.count({ where: { action: 'screen.update' } })).toBe(1);
    // Categoria de outro evento: recusa.
    const bad = await org('PATCH', `/api/screens/${screen.id}`, { name: 'TV do box', eventId: other.ev.id, categoryId: mx2.id });
    expect(bad.json().details[0].field).toBe('categoryId');
  });

  it('evento apagado: a TV fica conectada, mas sem evento', async () => {
    const { tv, ev } = await paired();
    await db.eventCategory.deleteMany({ where: { eventId: ev.id } });
    await db.event.delete({ where: { id: ev.id } });
    expect((await stateOf(tv.token)).json()).toEqual({ status: 'PAIRED', name: 'TV do box', eventId: null, categoryId: null });
  });

  it('desconectar apaga a TV (auditado): ela recebe 404 e volta a pedir código', async () => {
    const { org, tv, screen } = await paired();
    expect((await org('DELETE', `/api/screens/${screen.id}`)).statusCode).toBe(204);
    expect((await stateOf(tv.token)).statusCode).toBe(404);
    expect(await db.auditLog.count({ where: { action: 'screen.unpair', entityId: screen.id } })).toBe(1);
    expect((await org('DELETE', `/api/screens/${screen.id}`)).statusCode).toBe(404);
  });
});

describe('música de fundo (ADR 0015)', () => {
  const files: MusicStorage = {
    createUploadUrl: async (path) => path,
    inspect: async () => null,
    remove: async () => undefined,
    publicUrl: (path) => `https://musicas.test/${path}`,
  };
  beforeEach(async () => {
    await app.close();
    app = await integrationApp(db, {}, { now: () => now, musicStorage: files });
  });

  async function pairedTv() {
    const { ev } = await event();
    const tv = await newScreen();
    const sec = await actingAs(app, db, 'SECRETARY');
    const screen = (await sec('POST', '/api/screens/pair', { code: tv.code, name: 'TV', eventId: ev.id, categoryId: null })).json() as ScreenDto;
    const sound = (body: object) => sec('PATCH', `/api/screens/${screen.id}/sound`, body);
    const listed = async () => (await sec('GET', '/api/screens')).json() as { screens: ScreenDto[]; musicTrackCount: number };
    return { ev, tv, sec, screen, sound, listed };
  }
  async function addTracks() {
    const track = (title: string, position: number, status: 'READY' | 'UPLOADING') =>
      db.musicTrack.create({ data: { title, path: `${title}.mp3`, sizeBytes: 10, position, status } });
    const b = await track('b', 1, 'READY');
    const a = await track('a', 0, 'READY');
    await track('c', 2, 'UPLOADING');
    return [a, b].map((t) => ({ id: t.id, url: `https://musicas.test/${t.path}` }));
  }

  it('começa desligada e com 60%; a TV não recebe música', async () => {
    const { tv, screen } = await pairedTv();
    await addTracks();
    expect(screen).toMatchObject({ musicEnabled: false, musicVolume: 60, soundStatus: null });
    expect((await stateOf(tv.token)).json()).not.toHaveProperty('music');
  });

  it('a secretaria liga com volume 35: a TV recebe só as prontas, na ordem', async () => {
    const { tv, sound, listed } = await pairedTv();
    const tracks = await addTracks();
    const res = await sound({ musicEnabled: true, musicVolume: 35 });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ musicEnabled: true, musicVolume: 35 });
    expect((await stateOf(tv.token)).json().music).toEqual({ volume: 35, tracks });
    expect((await listed()).musicTrackCount).toBe(2);
  });

  it('ligada sem nenhuma música: lista vazia, e o painel sabe', async () => {
    const { tv, sound, listed } = await pairedTv();
    await sound({ musicEnabled: true, musicVolume: 60 });
    expect((await stateOf(tv.token)).json().music).toEqual({ volume: 60, tracks: [] });
    expect((await listed()).musicTrackCount).toBe(0);
  });

  it('sem evento ou sem armazenamento: a TV não recebe música', async () => {
    const { ev, tv, sound } = await pairedTv();
    await addTracks();
    await sound({ musicEnabled: true, musicVolume: 60 });
    await app.close();
    app = await integrationApp(db, {}, { now: () => now });
    expect((await stateOf(tv.token)).json()).not.toHaveProperty('music');
    await app.close();
    app = await integrationApp(db, {}, { now: () => now, musicStorage: files });
    expect((await stateOf(tv.token)).json()).toHaveProperty('music');
    await db.eventCategory.deleteMany({ where: { eventId: ev.id } });
    await db.event.delete({ where: { id: ev.id } });
    expect((await stateOf(tv.token)).json()).not.toHaveProperty('music');
  });

  it('volume fora de 0 a 100, TV inexistente ou aguardando código e outros perfis: recusado', async () => {
    const { sec, sound, screen } = await pairedTv();
    for (const musicVolume of [101, -1, 10.5]) expect((await sound({ musicEnabled: true, musicVolume })).statusCode).toBe(400);
    for (const musicVolume of [0, 100]) expect((await sound({ musicEnabled: true, musicVolume })).statusCode).toBe(200);
    const body = { musicEnabled: true, musicVolume: 50 };
    await newScreen();
    const waiting = await db.screen.findFirstOrThrow({ where: { pairedAt: null } });
    for (const id of [waiting.id, '019a8f00-0000-7000-8000-000000000001']) {
      expect((await sec('PATCH', `/api/screens/${id}/sound`, body)).statusCode).toBe(404);
    }
    for (const role of ['PILOT', 'TIMEKEEPER'] as const) {
      const other = await actingAs(app, db, role);
      expect((await other('PATCH', `/api/screens/${screen.id}/sound`, body)).statusCode).toBe(403);
    }
  });

  it('a TV conta a situação do som; ausente ou desconhecida vira nula', async () => {
    const { tv, listed } = await pairedTv();
    const tell = (sound?: string) =>
      app.inject({ method: 'GET', url: '/api/public/screens/me', headers: { 'x-screen-token': tv.token, ...(sound ? { 'x-screen-sound': sound } : {}) } });
    for (const [sent, shown] of [['blocked', 'BLOCKED'], ['playing', 'PLAYING'], ['error', 'ERROR'], ['qualquer', null], ['blocked', 'BLOCKED'], [undefined, null]] as const) {
      expect((await tell(sent)).statusCode).toBe(200);
      expect((await listed()).screens[0]!.soundStatus).toBe(shown);
    }
  });

  it('auditoria com antes e depois; repetir o mesmo valor não gera outra', async () => {
    const { sound } = await pairedTv();
    await sound({ musicEnabled: true, musicVolume: 35 });
    await sound({ musicEnabled: true, musicVolume: 35 });
    const logs = await db.auditLog.findMany({ where: { action: 'screen.sound' } });
    expect(logs).toHaveLength(1);
    expect(logs[0]).toMatchObject({ before: { musicEnabled: false, musicVolume: 60 }, after: { musicEnabled: true, musicVolume: 35 } });
  });
});
