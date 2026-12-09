import type { PrismaClient } from '@mxpro/db';
import { MOTOCROSS_TEMPLATE } from '@mxpro/rules-engine';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { actingAs, createUser, integrationApp, resetDb, testDb } from './db-helpers.ts';

/** Lista de baterias e pacote offline da cronometragem (fase 5, spec §5.3 e §5.5). */

let db: PrismaClient;
let app: Awaited<ReturnType<typeof integrationApp>>;
let org: Awaited<ReturnType<typeof actingAs>>;
let tk: Awaited<ReturnType<typeof actingAs>>;
let now: Date;
let pilots = 0;

beforeAll(() => {
  db = testDb();
});
afterAll(async () => {
  await db.$disconnect();
});
beforeEach(async () => {
  await app?.close();
  await resetDb(db);
  now = new Date('2027-03-13T15:00:00Z');
  app = await integrationApp(db, {}, { now: () => now });
  org = await actingAs(app, db, 'ORGANIZER');
  tk = await actingAs(app, db, 'TIMEKEEPER');
});

async function newEvent(name: string, endDate: string, status: 'PUBLISHED' | 'DRAFT' = 'PUBLISHED') {
  const event = (await org('POST', '/api/events', { name, startDate: endDate, endDate, venue: 'Pista', city: 'Lages', state: 'SC' })).json();
  await db.event.update({ where: { id: event.id }, data: { status } });
  return event;
}

async function category(eventId: string, name: string) {
  const cat = (await org('POST', '/api/categories', { name })).json();
  return (await org('POST', `/api/events/${eventId}/categories`, { categoryId: cat.id, modality: 'MOTOCROSS', entryFeeCents: 15000 })).json();
}

async function register(eventId: string, ecId: string, raceNumber: string) {
  const pilot = await createUser(db, { email: `p${++pilots}@mxpro.test`, role: 'PILOT', name: `Piloto ${raceNumber}` });
  return db.registration.create({
    data: { eventId, eventCategoryId: ecId, pilotId: pilot.id, raceNumber, bike: 'Honda', entryFeeCents: 15000, status: 'CONFIRMED', confirmedAt: now },
  });
}

async function heatOf(eventId: string, name: string, ecIds: string[], scheduledAt?: string) {
  return (await org('POST', `/api/events/${eventId}/heats`, { name, eventCategoryIds: ecIds, ...(scheduledAt ? { scheduledAt } : {}) })).json();
}

describe('GET /api/timekeeping/heats', () => {
  it('lista só baterias de evento publicado que ainda não acabou, sem canceladas, por horário; gridReady reflete o grid', async () => {
    const ev = await newEvent('Etapa 2', '2027-03-13');
    const mx2 = await category(ev.id, 'MX2');
    const late = await heatOf(ev.id, 'Bateria 2', [mx2.id], '2027-03-13T18:00:00Z');
    const early = await heatOf(ev.id, 'Bateria 1', [mx2.id], '2027-03-13T14:00:00Z');
    const canceled = await heatOf(ev.id, 'Cancelada', [mx2.id]);
    await db.heat.update({ where: { id: canceled.id }, data: { status: 'CANCELED' } });
    await register(ev.id, mx2.id, '14');
    await org('POST', `/api/events/${ev.id}/heats/${early.id}/grid`, {});

    const past = await newEvent('Etapa 1', '2027-03-12');
    const pc = await category(past.id, 'MX2 passada');
    await heatOf(past.id, 'Velha', [pc.id]);
    const draft = await newEvent('Rascunho', '2027-04-01', 'DRAFT');
    const dc = await category(draft.id, 'MX2 rascunho');
    await heatOf(draft.id, 'Rascunho', [dc.id]);

    const res = await tk('GET', '/api/timekeeping/heats');
    expect(res.statusCode).toBe(200);
    const list = res.json();
    expect(list.map((h: { id: string }) => h.id)).toEqual([early.id, late.id]);
    expect(list[0]).toMatchObject({ name: 'Bateria 1', eventId: ev.id, eventName: 'Etapa 2', categoryNames: ['MX2'], gridReady: true, status: 'SCHEDULED' });
    expect(list[1].gridReady).toBe(false);
  });

  it('usa o fuso do evento: às 01:00Z de 14/03 ainda é 13/03 em São Paulo', async () => {
    const ev = await newEvent('Etapa', '2027-03-13');
    const c = await category(ev.id, 'MX2');
    await heatOf(ev.id, 'B1', [c.id]);
    now = new Date('2027-03-14T01:00:00Z');
    expect((await tk('GET', '/api/timekeeping/heats')).json()).toHaveLength(1);
    now = new Date('2027-03-14T04:00:00Z');
    expect((await tk('GET', '/api/timekeeping/heats')).json()).toHaveLength(0);
  });

  it('PILOT e SECRETARY recebem 403; ORGANIZER pode', async () => {
    for (const role of ['PILOT', 'SECRETARY'] as const) {
      const who = await actingAs(app, db, role);
      expect((await who('GET', '/api/timekeeping/heats')).statusCode).toBe(403);
    }
    expect((await org('GET', '/api/timekeeping/heats')).statusCode).toBe(200);
  });
});

describe('GET /api/timekeeping/heats/:heatId (pacote offline)', () => {
  async function setup() {
    const ev = await newEvent('Etapa 2', '2027-03-13');
    const mx2 = await category(ev.id, 'MX2');
    const heat = await heatOf(ev.id, 'Bateria 1', [mx2.id], '2027-03-13T14:00:00Z');
    const r1 = await register(ev.id, mx2.id, '14');
    const r2 = await register(ev.id, mx2.id, '27');
    const r3 = await register(ev.id, mx2.id, '88');
    return { ev, mx2, heat, r1, r2, r3, url: `/api/timekeeping/heats/${heat.id}` };
  }

  it('traz o grid na ordem (só confirmados), a versão mais alta das regras e serverNow, sem dados pessoais', async () => {
    const { ev, mx2, heat, r1, r2, r3, url } = await setup();
    await org('PUT', `/api/events/${ev.id}/categories/${mx2.id}/rules`, { config: MOTOCROSS_TEMPLATE });
    await org('POST', `/api/events/${ev.id}/heats/${heat.id}/grid`, {});
    // Ordem do grid forçada; r3 é cancelado depois do grid e some do pacote.
    await db.gridPosition.deleteMany({ where: { heatId: heat.id } });
    await db.gridPosition.createMany({
      data: [
        { heatId: heat.id, registrationId: r2.id, position: 1 },
        { heatId: heat.id, registrationId: r3.id, position: 2 },
        { heatId: heat.id, registrationId: r1.id, position: 3 },
      ],
    });
    await db.registration.update({ where: { id: r3.id }, data: { status: 'CANCELED' } });
    const v1 = await db.raceConfigVersion.findFirstOrThrow({ where: { eventCategoryId: mx2.id } });
    const v2 = await db.raceConfigVersion.create({ data: { eventCategoryId: mx2.id, version: v1.version + 1, config: v1.config as object, reason: 'ajuste' } });

    const res = await tk('GET', url);
    expect(res.statusCode).toBe(200);
    const pack = res.json();
    expect(pack.entries).toEqual([
      { registrationId: r2.id, raceNumber: '27', pilotName: 'Piloto 27', categoryId: mx2.category.id, eventCategoryId: mx2.id },
      { registrationId: r1.id, raceNumber: '14', pilotName: 'Piloto 14', categoryId: mx2.category.id, eventCategoryId: mx2.id },
    ]);
    expect(pack.categories).toHaveLength(1);
    expect(pack.categories[0]).toMatchObject({ eventCategoryId: mx2.id, name: 'MX2', configVersionId: v2.id });
    expect(pack.categories[0].config.schemaVersion).toBeDefined();
    expect(pack.serverNow).toBe(now.getTime());
    expect(pack.heat).toMatchObject({ id: heat.id, timeZone: 'America/Sao_Paulo', gridReady: true, categoryNames: ['MX2'] });
    expect(JSON.stringify(pack)).not.toMatch(/email|phone|cpf/i);
  });

  it('sem grid (opcional): confirmados das categorias da bateria pela ordem do nº de largada', async () => {
    const { ev, mx2, r1, r2, r3, url } = await setup();
    await org('PUT', `/api/events/${ev.id}/categories/${mx2.id}/rules`, { config: MOTOCROSS_TEMPLATE });
    await db.registration.update({ where: { id: r2.id }, data: { status: 'CANCELED' } });
    const res = await tk('GET', url);
    expect(res.statusCode).toBe(200);
    expect(res.json().heat.gridReady).toBe(false);
    expect(res.json().entries.map((e: { registrationId: string }) => e.registrationId)).toEqual([r1.id, r3.id]);
  });

  it('com grid: confirmado depois de gerar entra no fim, pela ordem do nº', async () => {
    const { ev, mx2, heat, r1, r2, r3, url } = await setup();
    await org('PUT', `/api/events/${ev.id}/categories/${mx2.id}/rules`, { config: MOTOCROSS_TEMPLATE });
    await db.gridPosition.createMany({
      data: [
        { heatId: heat.id, registrationId: r3.id, position: 1 },
        { heatId: heat.id, registrationId: r2.id, position: 2 },
      ],
    });
    await db.heat.update({ where: { id: heat.id }, data: { gridGeneratedAt: now, gridMethod: 'GRID_REGISTRATION_ORDER' } });
    const res = await tk('GET', url);
    expect(res.statusCode).toBe(200);
    expect(res.json().entries.map((e: { registrationId: string }) => e.registrationId)).toEqual([r3.id, r2.id, r1.id]);
  });

  it('categoria sem regras salvas: 409 RULES_PENDING', async () => {
    const { ev, heat, url } = await setup();
    await org('POST', `/api/events/${ev.id}/heats/${heat.id}/grid`, {});
    const res = await tk('GET', url);
    expect(res.statusCode).toBe(409);
    expect(res.json().code).toBe('RULES_PENDING');
  });

  it('bateria inexistente ou id malformado: 404 HEAT_NOT_FOUND; PILOT e SECRETARY: 403', async () => {
    const { url } = await setup();
    expect((await tk('GET', '/api/timekeeping/heats/019a0000-0000-7000-8000-000000000000')).json().code).toBe('HEAT_NOT_FOUND');
    expect((await tk('GET', '/api/timekeeping/heats/xyz')).statusCode).toBe(404);
    for (const role of ['PILOT', 'SECRETARY'] as const) {
      const who = await actingAs(app, db, role);
      expect((await who('GET', url)).statusCode).toBe(403);
    }
  });
});
