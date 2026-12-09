import type { PrismaClient } from '@mxpro/db';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { actingAs, integrationApp, resetDb, testDb } from './db-helpers.ts';

let db: PrismaClient;
let app: Awaited<ReturnType<typeof integrationApp>>;
let asOrganizer: Awaited<ReturnType<typeof actingAs>>;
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
  asOrganizer = await actingAs(app, db, 'ORGANIZER');
  const res = await asOrganizer('POST', '/api/events', {
    name: 'Copa Verão de Motocross - Etapa 2',
    startDate: '2027-03-13',
    endDate: '2027-03-13',
    venue: 'Pista Terra Vermelha',
    city: 'Campo Largo',
    state: 'PR',
  });
  eventId = res.json().id;
});

const UNKNOWN_ID = '019a8f00-0000-7000-8000-0000000000aa';
const sponsor = (n: number) => ({ name: `Patrocinador ${n}`, logoUrl: `https://cdn.exemplo.com/logo-${n}.png` });

describe('patrocinadores do evento', () => {
  it('PUT salva na ordem enviada e GET devolve na mesma ordem', async () => {
    const put = await asOrganizer('PUT', `/api/events/${eventId}/sponsors`, { sponsors: [sponsor(3), sponsor(1), sponsor(2)] });
    expect(put.statusCode).toBe(200);
    const saved = put.json().sponsors;
    expect(saved.map((s: { name: string }) => s.name)).toEqual(['Patrocinador 3', 'Patrocinador 1', 'Patrocinador 2']);
    expect(saved.map((s: { position: number }) => s.position)).toEqual([0, 1, 2]);

    const get = await asOrganizer('GET', `/api/events/${eventId}/sponsors`);
    expect(get.statusCode).toBe(200);
    expect(get.json().sponsors).toEqual(saved);
  });

  it('PUT com lista vazia limpa tudo', async () => {
    await asOrganizer('PUT', `/api/events/${eventId}/sponsors`, { sponsors: [sponsor(1)] });
    const put = await asOrganizer('PUT', `/api/events/${eventId}/sponsors`, { sponsors: [] });
    expect(put.statusCode).toBe(200);
    expect(put.json().sponsors).toEqual([]);
    expect(await db.eventSponsor.count()).toBe(0);
  });

  it('recusa logoUrl que não seja https', async () => {
    for (const logoUrl of ['http://cdn.exemplo.com/a.png', 'javascript:alert(1)']) {
      const res = await asOrganizer('PUT', `/api/events/${eventId}/sponsors`, { sponsors: [{ name: 'X', logoUrl }] });
      expect(res.statusCode).toBe(400);
    }
  });

  it('recusa mais de 20 patrocinadores', async () => {
    const res = await asOrganizer('PUT', `/api/events/${eventId}/sponsors`, { sponsors: Array.from({ length: 21 }, (_, i) => sponsor(i)) });
    expect(res.statusCode).toBe(400);
  });

  it('secretaria lê mas não altera (403); sem login 401', async () => {
    const asSecretary = await actingAs(app, db, 'SECRETARY');
    expect((await asSecretary('GET', `/api/events/${eventId}/sponsors`)).statusCode).toBe(200);
    expect((await asSecretary('PUT', `/api/events/${eventId}/sponsors`, { sponsors: [] })).statusCode).toBe(403);
    expect((await app.inject({ method: 'GET', url: `/api/events/${eventId}/sponsors` })).statusCode).toBe(401);
    expect((await app.inject({ method: 'PUT', url: `/api/events/${eventId}/sponsors`, payload: { sponsors: [] } })).statusCode).toBe(401);
  });

  it('evento inexistente: 404', async () => {
    expect((await asOrganizer('GET', `/api/events/${UNKNOWN_ID}/sponsors`)).statusCode).toBe(404);
    expect((await asOrganizer('PUT', `/api/events/${UNKNOWN_ID}/sponsors`, { sponsors: [] })).statusCode).toBe(404);
  });

  it('grava auditoria event.sponsors.update com antes e depois', async () => {
    await asOrganizer('PUT', `/api/events/${eventId}/sponsors`, { sponsors: [sponsor(1)] });
    await asOrganizer('PUT', `/api/events/${eventId}/sponsors`, { sponsors: [sponsor(2)] });
    const logs = await db.auditLog.findMany({ where: { action: 'event.sponsors.update' }, orderBy: { createdAt: 'asc' } });
    expect(logs).toHaveLength(2);
    expect(logs[1]).toMatchObject({ entityType: 'event', entityId: eventId });
    expect(logs[1]!.userId).not.toBeNull();
    expect((logs[1]!.before as { name: string }[]).map((s) => s.name)).toEqual(['Patrocinador 1']);
    expect((logs[1]!.after as { name: string }[]).map((s) => s.name)).toEqual(['Patrocinador 2']);
  });
});

/** PNG "de mentira": cabeçalho real + enchimento (o servidor confere os bytes mágicos e o tamanho). */
const png = (seed = 1) => Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(32, seed)]);
const upload = (data: Buffer, contentType = 'image/png') => ({ contentType, dataBase64: data.toString('base64') });

describe('imagem do patrocinador (arquivo enviado)', () => {
  const imagesUrl = () => `/api/events/${eventId}/sponsor-images`;
  const send = async (seed = 1) => {
    const res = await asOrganizer('POST', imagesUrl(), upload(png(seed)));
    expect(res.statusCode).toBe(201);
    return res.json() as { imageId: string; imageVersion: string };
  };

  it('envia, usa na lista e o ao vivo público serve a imagem com tipo, nosniff e cache longo', async () => {
    const { imageId, imageVersion } = await send();
    expect(imageVersion).toMatch(/^[0-9a-f]{16}$/);
    const put = await asOrganizer('PUT', `/api/events/${eventId}/sponsors`, { sponsors: [{ name: 'Oficina X', imageId }, sponsor(2)] });
    expect(put.statusCode).toBe(200);
    expect(put.json().sponsors).toMatchObject([
      { name: 'Oficina X', imageId, imageVersion, logoUrl: null },
      { name: 'Patrocinador 2', imageId: null, imageVersion: null, logoUrl: 'https://cdn.exemplo.com/logo-2.png' },
    ]);

    // Prévia do painel.
    const preview = await asOrganizer('GET', `${imagesUrl()}/${imageId}`);
    expect(preview.statusCode).toBe(200);
    expect(preview.rawPayload.equals(png())).toBe(true);

    // Rascunho: nada público.
    expect((await app.inject({ method: 'GET', url: `/api/public/live/events/${eventId}/sponsor-images/${imageId}` })).statusCode).toBe(404);
    await db.event.update({ where: { id: eventId }, data: { status: 'PUBLISHED' } });
    const live = (await app.inject({ method: 'GET', url: `/api/public/live/events/${eventId}` })).json();
    const url = `/api/public/live/events/${eventId}/sponsor-images/${imageId}?v=${imageVersion}`;
    expect(live.sponsors).toEqual([
      { name: 'Oficina X', logoUrl: url },
      { name: 'Patrocinador 2', logoUrl: 'https://cdn.exemplo.com/logo-2.png' },
    ]);
    const pub = await app.inject({ method: 'GET', url });
    expect(pub.statusCode).toBe(200);
    expect(pub.headers['content-type']).toBe('image/png');
    expect(pub.headers['x-content-type-options']).toBe('nosniff');
    expect(pub.headers['cache-control']).toContain('immutable');
    expect(pub.rawPayload.equals(png())).toBe(true);
    // ETag igual: 304 sem corpo.
    const again = await app.inject({ method: 'GET', url, headers: { 'if-none-match': pub.headers.etag as string } });
    expect(again.statusCode).toBe(304);
  });

  it('mesma imagem duas vezes: o mesmo id; imagem sem uso sai ao salvar a lista', async () => {
    const a = await send(1);
    expect((await send(1)).imageId).toBe(a.imageId);
    const b = await send(2);
    await asOrganizer('PUT', `/api/events/${eventId}/sponsors`, { sponsors: [{ name: 'A', imageId: a.imageId }] });
    expect((await db.eventSponsorImage.findMany({ select: { id: true } })).map((i) => i.id)).toEqual([a.imageId]);
    expect(b.imageId).not.toBe(a.imageId);
    // Auditoria: a origem do logo, nunca os bytes.
    const log = await db.auditLog.findFirstOrThrow({ where: { action: 'event.sponsors.update' } });
    expect(log.after).toEqual([{ name: 'A', logoUrl: null, imageId: a.imageId, imageVersion: a.imageVersion }]);
  });

  it('recusa: imagem que não é PNG/JPG/WebP, tipo que não bate, id de outro evento, nem imagem nem link, os dois', async () => {
    const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>');
    expect((await asOrganizer('POST', imagesUrl(), upload(svg, 'image/png'))).json()).toMatchObject({ code: 'INVALID_LOGO' });
    expect((await asOrganizer('POST', imagesUrl(), upload(png(), 'image/jpeg'))).statusCode).toBe(400);

    const created = await asOrganizer('POST', '/api/events', { name: 'Outro evento', startDate: '2027-04-10', endDate: '2027-04-10', venue: 'Pista Azul', city: 'Curitiba', state: 'PR' });
    expect(created.statusCode).toBe(201);
    const other = created.json().id;
    const foreign = (await asOrganizer('POST', `/api/events/${other}/sponsor-images`, upload(png(9)))).json().imageId;
    const res = await asOrganizer('PUT', `/api/events/${eventId}/sponsors`, { sponsors: [{ name: 'X', imageId: foreign }] });
    expect(res.statusCode).toBe(400);
    expect(res.json().details).toEqual([{ field: 'sponsors.0.imageId', message: 'Imagem não encontrada. Envie o arquivo de novo.' }]);

    expect((await asOrganizer('PUT', `/api/events/${eventId}/sponsors`, { sponsors: [{ name: 'X' }] })).statusCode).toBe(400);
    const { imageId } = await send();
    const both = { name: 'X', imageId, logoUrl: 'https://cdn.exemplo.com/x.png' };
    expect((await asOrganizer('PUT', `/api/events/${eventId}/sponsors`, { sponsors: [both] })).statusCode).toBe(400);
  });

  it('secretaria vê a prévia mas não envia (403); sem login 401; id malformado 404', async () => {
    const { imageId } = await send();
    const asSecretary = await actingAs(app, db, 'SECRETARY');
    expect((await asSecretary('GET', `${imagesUrl()}/${imageId}`)).statusCode).toBe(200);
    expect((await asSecretary('POST', imagesUrl(), upload(png(3)))).statusCode).toBe(403);
    expect((await app.inject({ method: 'POST', url: imagesUrl(), payload: upload(png(3)) })).statusCode).toBe(401);
    expect((await asOrganizer('GET', `${imagesUrl()}/nao-e-uuid`)).statusCode).toBe(404);
  });

  it('excluir o evento leva os patrocinadores e as imagens junto', async () => {
    const { imageId } = await send();
    await asOrganizer('PUT', `/api/events/${eventId}/sponsors`, { sponsors: [{ name: 'A', imageId }] });
    await db.event.delete({ where: { id: eventId } });
    expect(await db.eventSponsor.count()).toBe(0);
    expect(await db.eventSponsorImage.count()).toBe(0);
  });
});

describe('opções do telão do evento', () => {
  const url = () => `/api/events/${eventId}/board`;

  it('começa desligado; o organizador liga, o GET e o ao vivo público refletem e a troca é auditada', async () => {
    expect((await asOrganizer('GET', url())).json()).toEqual({ alternatesEnduro: false });
    const put = await asOrganizer('PUT', url(), { alternatesEnduro: true });
    expect(put.statusCode).toBe(200);
    expect(put.json()).toEqual({ alternatesEnduro: true });
    expect((await asOrganizer('GET', url())).json()).toEqual({ alternatesEnduro: true });

    await db.event.update({ where: { id: eventId }, data: { status: 'PUBLISHED' } });
    const live = await app.inject({ method: 'GET', url: `/api/public/live/events/${eventId}` });
    expect(live.json().boardAlternatesEnduro).toBe(true);

    // Mesmo valor de novo: nada muda, nem auditoria repetida.
    await asOrganizer('PUT', url(), { alternatesEnduro: true });
    const logs = await db.auditLog.findMany({ where: { action: 'event.board.update' } });
    expect(logs).toHaveLength(1);
    expect(logs[0]).toMatchObject({ entityType: 'event', entityId: eventId, before: { alternatesEnduro: false }, after: { alternatesEnduro: true } });
  });

  it('corpo inválido: 400; secretaria lê mas não altera (403); sem login 401; evento inexistente 404', async () => {
    expect((await asOrganizer('PUT', url(), { alternatesEnduro: 'sim' })).statusCode).toBe(400);
    const asSecretary = await actingAs(app, db, 'SECRETARY');
    expect((await asSecretary('GET', url())).statusCode).toBe(200);
    expect((await asSecretary('PUT', url(), { alternatesEnduro: true })).statusCode).toBe(403);
    expect((await app.inject({ method: 'GET', url: url() })).statusCode).toBe(401);
    expect((await asOrganizer('PUT', `/api/events/${UNKNOWN_ID}/board`, { alternatesEnduro: true })).statusCode).toBe(404);
  });
});
