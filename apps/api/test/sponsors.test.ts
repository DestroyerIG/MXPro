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
