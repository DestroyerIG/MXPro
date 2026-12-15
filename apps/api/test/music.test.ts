import type { PrismaClient } from '@mxpro/db';
import { MAX_MUSIC_BYTES, type MusicTrackDto } from '@mxpro/shared';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { MusicStorage } from '../src/music/music-storage.ts';
import { actingAs, integrationApp, resetDb, testDb } from './db-helpers.ts';

/** Biblioteca de músicas do telão (ADR 0015). Banco real; armazenamento em memória. */

const MP3 = new Uint8Array([0x49, 0x44, 0x33, 4]);
const ID = '019a8f00-0000-7000-8000-000000000001';

class MemoryStorage implements MusicStorage {
  files = new Map<string, { sizeBytes: number; head: Uint8Array }>();
  failRemove = false;
  async createUploadUrl(path: string) {
    return `https://envio.test/${path}`;
  }
  async inspect(path: string) {
    return this.files.get(path) ?? null;
  }
  async remove(paths: string[]) {
    if (this.failRemove) throw new Error('fora do ar');
    for (const p of paths) this.files.delete(p);
  }
  publicUrl(path: string) {
    return `https://musicas.test/${path}`;
  }
}

let db: PrismaClient;
let app: Awaited<ReturnType<typeof integrationApp>>;
let storage: MemoryStorage;
let now: Date;
let org: Awaited<ReturnType<typeof actingAs>>;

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
  storage = new MemoryStorage();
  now = new Date('2099-03-13T12:00:00.000Z');
  app = await integrationApp(db, {}, { musicStorage: storage, now: () => now });
  org = await actingAs(app, db, 'ORGANIZER');
});

const create = (fileName = 'Rock.mp3', sizeBytes = 4000) => org('POST', '/api/music/tracks', { fileName, sizeBytes });
const pathOf = (uploadUrl: string) => uploadUrl.replace('https://envio.test/', '');
const confirm = (id: string) => org('POST', `/api/music/tracks/${id}/confirm`);
const list = async () => (await org('GET', '/api/music')).json().tracks as MusicTrackDto[];
const audits = (action: string) => db.auditLog.findMany({ where: { action } });

/** Cria, "envia" o arquivo e confirma. */
async function upload(fileName = 'Rock.mp3') {
  const created = (await create(fileName)).json();
  storage.files.set(pathOf(created.uploadUrl), { sizeBytes: 4000, head: MP3 });
  const res = await confirm(created.id);
  expect(res.statusCode).toBe(200);
  return res.json() as MusicTrackDto;
}

/** Linhas prontas direto no banco, para chegar perto do limite. */
const fill = (count: number) =>
  db.musicTrack.createMany({
    data: Array.from({ length: count }, (_, i) => ({ title: `M${i}`, path: `m${i}.mp3`, sizeBytes: 1, position: i, status: 'READY' as const })),
  });

describe('acesso', () => {
  it('só o organizador; secretaria 403 e visitante 401 em todas as rotas', async () => {
    const sec = await actingAs(app, db, 'SECRETARY');
    const routes = [
      ['GET', '/api/music'],
      ['POST', '/api/music/tracks'],
      ['POST', `/api/music/tracks/${ID}/confirm`],
      ['PATCH', `/api/music/tracks/${ID}`],
      ['PUT', '/api/music/order'],
      ['DELETE', `/api/music/tracks/${ID}`],
    ] as const;
    for (const [method, url] of routes) {
      expect((await sec(method, url)).statusCode, url).toBe(403);
      expect((await app.inject({ method, url })).statusCode, url).toBe(401);
    }
  });

  it('sem armazenamento configurado: a tela sabe, e enviar é recusado', async () => {
    await app.close();
    app = await integrationApp(db);
    org = await actingAs(app, db, 'ORGANIZER');
    expect((await org('GET', '/api/music')).json()).toEqual({ configured: false, tracks: [] });
    const res = await create();
    expect([res.statusCode, res.json().code]).toEqual([409, 'MUSIC_NOT_CONFIGURED']);
  });
});

describe('enviar', () => {
  it('só aparece depois de confirmada, no fim da lista, com o título do arquivo', async () => {
    await upload('Abertura.mp3');
    const res = await create('Rock da Largada.MP3');
    expect(res.statusCode).toBe(201);
    const { id, uploadUrl } = res.json();
    expect(pathOf(uploadUrl)).toMatch(/^[0-9a-f-]{36}\.mp3$/);
    expect(await list()).toHaveLength(1);

    storage.files.set(pathOf(uploadUrl), { sizeBytes: 5000, head: MP3 });
    const track = { id, title: 'Rock da Largada', sizeBytes: 5000, url: `https://musicas.test/${pathOf(uploadUrl)}` };
    expect((await confirm(id)).json()).toEqual(track);
    expect((await list())[1]).toEqual(track);

    // Confirmar de novo (resposta perdida na rede): mesma resposta, uma auditoria só.
    expect((await confirm(id)).json()).toEqual(track);
    const logs = await audits('music.create');
    expect(logs).toHaveLength(2);
    expect(JSON.stringify(logs)).not.toContain('envio.test');
  });

  it('outro formato e arquivo acima de 15 MB: erro no campo', async () => {
    expect((await create('som.wav')).json().details).toEqual([{ field: 'fileName', message: 'Envie um arquivo MP3.' }]);
    expect((await create('a.mp3', MAX_MUSIC_BYTES + 1)).json().details).toEqual([{ field: 'sizeBytes', message: 'A música passa de 15 MB.' }]);
    expect((await create('a.mp3', MAX_MUSIC_BYTES)).statusCode).toBe(201);
  });

  it('confirmar sem o arquivo ter chegado: 409, e dá para confirmar depois', async () => {
    const { id, uploadUrl } = (await create()).json();
    const res = await confirm(id);
    expect([res.statusCode, res.json().code]).toEqual([409, 'MUSIC_NOT_UPLOADED']);
    storage.files.set(pathOf(uploadUrl), { sizeBytes: 10, head: MP3 });
    expect((await confirm(id)).statusCode).toBe(200);
  });

  it.each([
    ['não é MP3', { sizeBytes: 10, head: new Uint8Array([0x25, 0x50, 0x44, 0x46]) }],
    ['maior que o limite', { sizeBytes: MAX_MUSIC_BYTES + 1, head: MP3 }],
  ])('arquivo que %s: recusado e apagado', async (_name, file) => {
    const { id, uploadUrl } = (await create()).json();
    storage.files.set(pathOf(uploadUrl), file);
    const res = await confirm(id);
    expect([res.statusCode, res.json().code]).toEqual([400, 'INVALID_MUSIC']);
    expect(storage.files.size).toBe(0);
    expect(await db.musicTrack.count()).toBe(0);
  });

  it('no máximo 30, mesmo com dois pedidos disputando a última vaga', async () => {
    await fill(29);
    const results = await Promise.all([create('a.mp3'), create('b.mp3')]);
    expect(results.map((r) => r.statusCode).sort()).toEqual([201, 409]);
    expect(results.find((r) => r.statusCode === 409)!.json().code).toBe('MUSIC_LIMIT');
  });

  it('envio abandonado há mais de 2 h libera a vaga e apaga o arquivo; o recente continua valendo', async () => {
    await fill(28);
    const old = (await create('velha.mp3')).json();
    storage.files.set(pathOf(old.uploadUrl), { sizeBytes: 10, head: MP3 });
    now = new Date(now.getTime() + 61 * 60_000);
    await create('recente.mp3');
    expect((await create('x.mp3')).statusCode).toBe(409);
    now = new Date(now.getTime() + 60 * 60_000);
    expect((await create('x.mp3')).statusCode).toBe(201);
    expect(storage.files.size).toBe(0);
    expect(await db.musicTrack.findUnique({ where: { id: old.id } })).toBeNull();
    expect(await db.musicTrack.count({ where: { status: 'UPLOADING' } })).toBe(2);
  });
});

describe('editar', () => {
  it('renomeia (com auditoria); título vazio ou música inexistente: erro', async () => {
    const t = await upload();
    expect((await org('PATCH', `/api/music/tracks/${t.id}`, { title: '  Hino ' })).json()).toEqual({ ...t, title: 'Hino' });
    expect((await audits('music.update'))[0]).toMatchObject({ before: { title: 'Rock' }, after: { title: 'Hino' } });
    expect((await org('PATCH', `/api/music/tracks/${t.id}`, { title: ' ' })).statusCode).toBe(400);
    expect((await org('PATCH', `/api/music/tracks/${ID}`, { title: 'X' })).statusCode).toBe(404);
  });

  it('muda a ordem; lista diferente da atual é recusada', async () => {
    const [a, b, c] = [await upload('A.mp3'), await upload('B.mp3'), await upload('C.mp3')];
    const order = (trackIds: string[]) => org('PUT', '/api/music/order', { trackIds });
    expect((await order([c.id, a.id, b.id])).json().tracks.map((t: MusicTrackDto) => t.title)).toEqual(['C', 'A', 'B']);
    expect((await list()).map((t) => t.title)).toEqual(['C', 'A', 'B']);
    expect(await audits('music.order')).toHaveLength(1);
    for (const wrong of [[a.id, b.id], [a.id, b.id, ID]]) {
      const res = await order(wrong);
      expect([res.statusCode, res.json().code]).toEqual([409, 'MUSIC_LIST_CHANGED']);
    }
    expect((await order([a.id, a.id, b.id])).statusCode).toBe(400);
  });

  it('remove da lista e do armazenamento; se o armazenamento falhar, some da lista mesmo assim', async () => {
    const [a, b] = [await upload('A.mp3'), await upload('B.mp3')];
    expect((await org('DELETE', `/api/music/tracks/${a.id}`)).statusCode).toBe(204);
    expect(storage.files.size).toBe(1);
    storage.failRemove = true;
    expect((await org('DELETE', `/api/music/tracks/${b.id}`)).statusCode).toBe(204);
    expect(await list()).toEqual([]);
    expect(await audits('music.remove')).toHaveLength(2);
    expect((await org('DELETE', `/api/music/tracks/${b.id}`)).statusCode).toBe(404);
  });

  it('envio que falhou pode ser descartado na hora, sem auditoria (nunca esteve na lista)', async () => {
    const { id } = (await create()).json();
    expect((await org('DELETE', `/api/music/tracks/${id}`)).statusCode).toBe(204);
    expect(await db.musicTrack.count()).toBe(0);
    expect(await audits('music.remove')).toEqual([]);
  });
});
