import { randomUUID } from 'node:crypto';
import type { PrismaClient } from '@mxpro/db';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { actingAs, createUser, integrationApp, resetDb, testDb } from './db-helpers.ts';

/**
 * Cronometragem append-only garantida pelo PRÓPRIO BANCO (migration cronometragem, spec §5.1):
 * evento de tempo não sofre UPDATE nem DELETE; correção = novo evento compensatório.
 */

let db: PrismaClient;
let app: Awaited<ReturnType<typeof integrationApp>>;
let as: Awaited<ReturnType<typeof actingAs>>;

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
  as = await actingAs(app, db, 'ORGANIZER');
});

async function setup() {
  const event = (
    await as('POST', '/api/events', { name: 'Etapa', startDate: '2027-03-13', endDate: '2027-03-13', venue: 'Pista', city: 'Lages', state: 'SC' })
  ).json();
  const category = (await as('POST', '/api/categories', { name: 'MX2' })).json();
  const ec = (await as('POST', `/api/events/${event.id}/categories`, { categoryId: category.id, modality: 'MOTOCROSS', entryFeeCents: 15000 })).json();
  const heat = (await as('POST', `/api/events/${event.id}/heats`, { name: 'Bat 1', eventCategoryIds: [ec.id] })).json();
  const pilot = await createUser(db, { email: `p-${Math.random().toString(36).slice(2, 8)}@mxpro.test`, role: 'PILOT' });
  const keeper = await createUser(db, { email: `t-${Math.random().toString(36).slice(2, 8)}@mxpro.test`, role: 'TIMEKEEPER' });
  const registration = await db.registration.create({
    data: {
      eventId: event.id,
      eventCategoryId: ec.id,
      pilotId: pilot.id,
      raceNumber: '27',
      bike: 'Honda CRF 250F',
      entryFeeCents: 15000,
      holdExpiresAt: new Date(Date.now() + 30 * 60_000),
    },
  });
  return { event, heat, keeper, registration };
}

function timingEvent(s: Awaited<ReturnType<typeof setup>>, patch: Record<string, unknown> = {}) {
  return db.timingEvent.create({
    data: {
      id: randomUUID(),
      heatId: s.heat.id,
      registrationId: s.registration.id,
      type: 'LAP_PASS',
      deviceTimestamp: new Date('2027-03-13T13:00:00.000Z'),
      source: 'MANUAL',
      deviceId: 'tablet-1',
      createdById: s.keeper.id,
      ...patch,
    },
  });
}

describe('enduro_stage_times append-only', () => {
  async function stageTime() {
    const s = await setup();
    const ec = await db.eventCategory.findFirstOrThrow({ where: { eventId: s.event.id } });
    return db.enduroStageTime.create({
      data: { eventCategoryId: ec.id, day: '2027-03-13', registrationId: s.registration.id, specialKey: 'es_tmpl0001', timeMs: 60_000, createdById: s.keeper.id },
    });
  }

  it('insere um tempo (e aceita timeMs nulo para apagar)', async () => {
    const t = await stageTime();
    expect(t.createdAt).toBeInstanceOf(Date);
    const cleared = await db.enduroStageTime.create({
      data: { eventCategoryId: t.eventCategoryId, day: t.day, registrationId: t.registrationId, specialKey: t.specialKey, timeMs: null, reason: 'Digitado errado', createdById: t.createdById },
    });
    expect(cleared.timeMs).toBeNull();
  });

  it('recusa UPDATE', async () => {
    const t = await stageTime();
    await expect(db.enduroStageTime.update({ where: { id: t.id }, data: { timeMs: 1 } })).rejects.toThrow(/append-only/);
  });

  it('recusa DELETE', async () => {
    const t = await stageTime();
    await expect(db.enduroStageTime.delete({ where: { id: t.id } })).rejects.toThrow(/append-only/);
    expect(await db.enduroStageTime.count()).toBe(1);
  });
});

describe('timing_events append-only', () => {
  it('insere um evento com serverReceivedAt e payload padrão', async () => {
    const s = await setup();
    const e = await timingEvent(s);
    expect(e.serverReceivedAt).toBeInstanceOf(Date);
    expect(e.payload).toEqual({});
  });

  it('recusa UPDATE', async () => {
    const e = await timingEvent(await setup());
    await expect(db.timingEvent.update({ where: { id: e.id }, data: { deviceId: 'outro' } })).rejects.toThrow(/append-only/);
  });

  it('recusa DELETE', async () => {
    const e = await timingEvent(await setup());
    await expect(db.timingEvent.delete({ where: { id: e.id } })).rejects.toThrow(/append-only/);
    expect(await db.timingEvent.count()).toBe(1);
  });

  it('não deixa excluir bateria que já tem evento', async () => {
    const s = await setup();
    await timingEvent(s);
    await expect(db.heat.delete({ where: { id: s.heat.id } })).rejects.toThrow();
    expect(await db.heat.count()).toBe(1);
  });

  it('PENALTY exige penaltyMs numérico e positivo', async () => {
    const s = await setup();
    await expect(timingEvent(s, { type: 'PENALTY', payload: {} })).rejects.toThrow();
    await expect(timingEvent(s, { type: 'PENALTY', payload: { penaltyMs: 0 } })).rejects.toThrow();
    await expect(timingEvent(s, { type: 'PENALTY', payload: { penaltyMs: 'dez' } })).rejects.toThrow();
    await expect(timingEvent(s, { type: 'PENALTY', payload: { penaltyMs: 10000 } })).resolves.toMatchObject({ type: 'PENALTY' });
  });

  it('UNDO exige undoneEventId', async () => {
    const s = await setup();
    await expect(timingEvent(s, { type: 'UNDO', payload: {} })).rejects.toThrow();
    await expect(timingEvent(s, { type: 'UNDO', payload: { undoneEventId: '019a8f00-0000-7000-8000-0000000000aa' } })).resolves.toBeTruthy();
  });

  it('sem registrationId só em HEAT_START, FINISH_FLAG ou com raceNumber', async () => {
    const s = await setup();
    await expect(timingEvent(s, { registrationId: null })).rejects.toThrow();
    await expect(timingEvent(s, { registrationId: null, payload: { raceNumber: '99' } })).resolves.toBeTruthy();
    await expect(timingEvent(s, { registrationId: null, type: 'HEAT_START' })).resolves.toBeTruthy();
    await expect(timingEvent(s, { registrationId: null, type: 'FINISH_FLAG' })).resolves.toBeTruthy();
    // UNDO de HEAT_START/FINISH_FLAG não tem piloto.
    await expect(timingEvent(s, { registrationId: null, type: 'UNDO', payload: { undoneEventId: '019a8f00-0000-7000-8000-0000000000aa' } })).resolves.toBeTruthy();
  });
});
