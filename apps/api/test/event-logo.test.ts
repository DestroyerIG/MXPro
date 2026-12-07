import { createHash } from 'node:crypto';
import type { PrismaClient } from '@mxpro/db';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { actingAs, integrationApp, resetDb, testDb } from './db-helpers.ts';

/** Logo do evento guardada no banco (ADR 0012). */

let db: PrismaClient;
let app: Awaited<ReturnType<typeof integrationApp>>;
let org: Awaited<ReturnType<typeof actingAs>>;
let eventId: string;

beforeAll(() => {
  db = testDb();
});
afterAll(async () => {
  await db.$disconnect();
});
beforeEach(async () => {
  await app?.close();
  await resetDb(db);
  app = await integrationApp(db);
  org = await actingAs(app, db, 'ORGANIZER');
  eventId = (
    await org('POST', '/api/events', {
      name: 'Copa Verão de Motocross - Etapa 2',
      startDate: '2027-03-13',
      endDate: '2027-03-13',
      venue: 'Pista Terra Vermelha',
      city: 'Campo Largo',
      state: 'PR',
    })
  ).json().id;
});

const PNG_HEADER = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
/** PNG "de mentira": cabeçalho real + enchimento (o servidor só confere os bytes mágicos e o tamanho). */
const png = (extra = 32, seed = 1) => Buffer.concat([Buffer.from(PNG_HEADER), Buffer.alloc(extra, seed)]);
const upload = (data: Buffer, contentType = 'image/png') => ({ contentType, dataBase64: data.toString('base64') });
const logoUrl = (id = eventId) => `/api/events/${id}/logo`;
const publicLogoUrl = (id = eventId) => `/api/public/events/${id}/logo`;
const INVALID = { code: 'INVALID_LOGO', message: 'Envie uma imagem PNG, JPG ou WebP de até 1 MB.' };

async function addCategoryAndPublish() {
  const cat = (await org('POST', '/api/categories', { name: 'MX2' })).json();
  await org('POST', `/api/events/${eventId}/categories`, { categoryId: cat.id, modality: 'MOTOCROSS', entryFeeCents: 15000 });
  expect((await org('POST', `/api/events/${eventId}/publish`)).statusCode).toBe(200);
}

describe('PUT/GET /api/events/:id/logo', () => {
  it('grava o PNG e o GET devolve os mesmos bytes com tipo, nosniff e ETag', async () => {
    const data = png();
    const put = await org('PUT', logoUrl(), upload(data));
    expect(put.statusCode).toBe(200);
    const sha = createHash('sha256').update(data).digest('hex');
    expect(put.json()).toEqual({ logoVersion: sha.slice(0, 16) });

    const get = await org('GET', logoUrl());
    expect(get.statusCode).toBe(200);
    expect(get.headers['content-type']).toBe('image/png');
    expect(get.headers['x-content-type-options']).toBe('nosniff');
    expect(get.headers['etag']).toBe(`"${sha}"`);
    expect(get.headers['cache-control']).toContain('private');
    expect(get.rawPayload.equals(data)).toBe(true);
  });

  it('responde 304 quando o ETag já é o do navegador (rota pública)', async () => {
    await org('PUT', logoUrl(), upload(png()));
    await addCategoryAndPublish();
    const etag = (await app.inject({ method: 'GET', url: publicLogoUrl() })).headers['etag'] as string;
    const res = await app.inject({ method: 'GET', url: publicLogoUrl(), headers: { 'if-none-match': etag } });
    expect(res.statusCode).toBe(304);
    expect(res.body).toBe('');
  });

  it('logoVersion aparece em GET /events/:id e na listagem; null sem logo', async () => {
    expect((await org('GET', `/api/events/${eventId}`)).json().logoVersion).toBeNull();
    const { logoVersion } = (await org('PUT', logoUrl(), upload(png()))).json();
    expect((await org('GET', `/api/events/${eventId}`)).json().logoVersion).toBe(logoVersion);
    expect((await org('GET', '/api/events')).json().events[0].logoVersion).toBe(logoVersion);
  });

  it('trocar a logo muda o logoVersion e os bytes', async () => {
    const first = (await org('PUT', logoUrl(), upload(png(32, 1)))).json().logoVersion;
    const second = (await org('PUT', logoUrl(), upload(png(32, 2)))).json().logoVersion;
    expect(second).not.toBe(first);
    expect(await db.eventLogo.count()).toBe(1);
    expect((await org('GET', logoUrl())).rawPayload.equals(png(32, 2))).toBe(true);
  });

  it('aceita JPEG e WebP pelos bytes mágicos', async () => {
    const jpeg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(16)]);
    expect((await org('PUT', logoUrl(), upload(jpeg, 'image/jpeg'))).statusCode).toBe(200);
    const webp = Buffer.concat([Buffer.from('RIFF'), Buffer.from([16, 0, 0, 0]), Buffer.from('WEBPVP8 '), Buffer.alloc(8)]);
    expect((await org('PUT', logoUrl(), upload(webp, 'image/webp'))).statusCode).toBe(200);
    expect((await org('GET', logoUrl())).headers['content-type']).toBe('image/webp');
  });

  it('SVG/HTML declarado como png: 400 INVALID_LOGO e nada gravado', async () => {
    for (const body of ['<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>', '<html><script>1</script></html>']) {
      const res = await org('PUT', logoUrl(), upload(Buffer.from(body)));
      expect(res.statusCode).toBe(400);
      expect(res.json()).toEqual(INVALID);
    }
    expect(await db.eventLogo.count()).toBe(0);
  });

  it('tipo declarado diferente do real, tipo svg, base64 inválido e corpo vazio: 400 INVALID_LOGO', async () => {
    const cases: object[] = [
      upload(png(), 'image/jpeg'),
      upload(png(), 'image/svg+xml'),
      { contentType: 'image/png', dataBase64: 'isto não é base64!!' },
      { contentType: 'image/png', dataBase64: 'abc' },
      { contentType: 'image/png', dataBase64: '' },
      { contentType: 'image/png' },
      {},
    ];
    for (const body of cases) {
      const res = await org('PUT', logoUrl(), body);
      expect(res.statusCode, JSON.stringify(body).slice(0, 60)).toBe(400);
      expect(res.json()).toEqual(INVALID);
    }
    expect(await db.eventLogo.count()).toBe(0);
  });

  it('mais de 1 MB decodificado: 400; exatamente 1 MB: aceita', async () => {
    const over = Buffer.concat([Buffer.from(PNG_HEADER), Buffer.alloc(1_048_576 - PNG_HEADER.length + 1)]);
    const res = await org('PUT', logoUrl(), upload(over));
    expect(res.statusCode).toBe(400);
    expect(res.json()).toEqual(INVALID);

    const exact = Buffer.concat([Buffer.from(PNG_HEADER), Buffer.alloc(1_048_576 - PNG_HEADER.length)]);
    expect((await org('PUT', logoUrl(), upload(exact))).statusCode).toBe(200);
  });

  it('corpo muito acima do limite da rota: recusado (4xx) sem gravar', async () => {
    const res = await org('PUT', logoUrl(), { contentType: 'image/png', dataBase64: 'A'.repeat(2_000_000) });
    expect(res.statusCode).toBe(413);
    expect(await db.eventLogo.count()).toBe(0);
  });

  it('secretaria vê a prévia mas não envia nem remove (403); sem login: 401', async () => {
    await org('PUT', logoUrl(), upload(png()));
    const sec = await actingAs(app, db, 'SECRETARY');
    expect((await sec('GET', logoUrl())).statusCode).toBe(200);
    expect((await sec('PUT', logoUrl(), upload(png()))).statusCode).toBe(403);
    expect((await sec('DELETE', logoUrl())).statusCode).toBe(403);
    expect((await app.inject({ method: 'GET', url: logoUrl() })).statusCode).toBe(401);
  });

  it('evento inexistente: 404; evento sem logo: GET 404', async () => {
    const unknown = '019a8f00-0000-7000-8000-0000000000aa';
    expect((await org('PUT', logoUrl(unknown), upload(png()))).statusCode).toBe(404);
    expect((await org('GET', logoUrl(unknown))).statusCode).toBe(404);
    expect((await org('DELETE', logoUrl(unknown))).statusCode).toBe(404);
    expect((await org('GET', logoUrl())).statusCode).toBe(404);
  });
});

describe('DELETE /api/events/:id/logo', () => {
  it('remove e o logoVersion volta a null; sem logo continua 204', async () => {
    await org('PUT', logoUrl(), upload(png()));
    expect((await org('DELETE', logoUrl())).statusCode).toBe(204);
    expect(await db.eventLogo.count()).toBe(0);
    expect((await org('GET', `/api/events/${eventId}`)).json().logoVersion).toBeNull();
    expect((await org('DELETE', logoUrl())).statusCode).toBe(204);
  });
});

describe('GET /api/public/events/:id/logo', () => {
  it('rascunho: 404 (mesmo com logo); publicado: bytes com cache longo e nosniff', async () => {
    const data = png();
    await org('PUT', logoUrl(), upload(data));
    expect((await app.inject({ method: 'GET', url: publicLogoUrl() })).statusCode).toBe(404);

    await addCategoryAndPublish();
    const res = await app.inject({ method: 'GET', url: publicLogoUrl() });
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toBe('image/png');
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['cache-control']).toBe('public, max-age=31536000, immutable');
    expect(res.rawPayload.equals(data)).toBe(true);
  });

  it('publicado sem logo: 404; evento cancelado: 404', async () => {
    await addCategoryAndPublish();
    expect((await app.inject({ method: 'GET', url: publicLogoUrl() })).statusCode).toBe(404);
    await org('PUT', logoUrl(), upload(png()));
    expect((await app.inject({ method: 'GET', url: publicLogoUrl() })).statusCode).toBe(200);
    await org('POST', `/api/events/${eventId}/cancel`, {});
    expect((await app.inject({ method: 'GET', url: publicLogoUrl() })).statusCode).toBe(404);
  });

  it('GET /public/events/:id traz o logoVersion (null sem logo)', async () => {
    await addCategoryAndPublish();
    expect((await app.inject({ method: 'GET', url: `/api/public/events/${eventId}` })).json().logoVersion).toBeNull();
    const { logoVersion } = (await org('PUT', logoUrl(), upload(png()))).json();
    expect((await app.inject({ method: 'GET', url: `/api/public/events/${eventId}` })).json().logoVersion).toBe(logoVersion);
  });
});

describe('auditoria da logo', () => {
  it('registra event.logo.update e event.logo.remove sem os bytes', async () => {
    const data = png();
    await org('PUT', logoUrl(), upload(data));
    await org('PUT', logoUrl(), upload(png(32, 2)));
    await org('DELETE', logoUrl());

    const logs = await db.auditLog.findMany({ where: { entityId: eventId, action: { startsWith: 'event.logo' } }, orderBy: { createdAt: 'asc' } });
    expect(logs.map((l) => l.action)).toEqual(['event.logo.update', 'event.logo.update', 'event.logo.remove']);
    expect(logs[0]!.after).toEqual({ contentType: 'image/png', sizeBytes: data.length, sha256: createHash('sha256').update(data).digest('hex') });
    expect(logs[1]!.before).toMatchObject({ sha256: createHash('sha256').update(data).digest('hex') });
    expect(logs[2]!.before).toMatchObject({ contentType: 'image/png' });
    expect(JSON.stringify(logs)).not.toContain(data.toString('base64'));
  });
});

describe('excluir evento com logo', () => {
  it('apaga o evento e a logo juntos', async () => {
    await org('PUT', logoUrl(), upload(png()));
    const res = await org('DELETE', `/api/events/${eventId}`, { confirmName: 'Copa Verão de Motocross - Etapa 2' });
    expect(res.statusCode).toBe(204);
    expect(await db.event.count()).toBe(0);
    expect(await db.eventLogo.count()).toBe(0);
  });
});
