import type { PrismaClient } from '@mxpro/db';
import { MOTOCROSS_TEMPLATE, type TimingEventInput } from '@mxpro/rules-engine';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { deriveHeatStatus } from '../src/timing/heat-status.ts';
import { actingAs, createUser, integrationApp, resetDb, testDb } from './db-helpers.ts';

/** Status da bateria derivado dos lançamentos, auditoria e versão das regras (fase 5, spec §5.3). */

let db: PrismaClient;
let app: Awaited<ReturnType<typeof integrationApp>>;
let org: Awaited<ReturnType<typeof actingAs>>;
let tk: Awaited<ReturnType<typeof actingAs>>;
let tkId: string;
let pilots = 0;
let seq = 0;
const now = new Date('2027-03-13T15:00:00Z');
const T0 = Date.parse('2027-03-13T15:00:00Z');

beforeAll(() => {
  db = testDb();
});
afterAll(async () => {
  await db.$disconnect();
});
beforeEach(async () => {
  await app?.close();
  await resetDb(db);
  app = await integrationApp(db, {}, { now: () => now });
  org = await actingAs(app, db, 'ORGANIZER');
  tk = await actingAs(app, db, 'TIMEKEEPER');
  tkId = (await db.user.findFirstOrThrow({ where: { role: 'TIMEKEEPER' } })).id;
});

const uuid = () => `019a8f00-0000-7000-8000-${String(++seq).padStart(12, '0')}`;

async function setup() {
  const ev = (await org('POST', '/api/events', { name: 'Etapa 2', startDate: '2027-03-13', endDate: '2027-03-13', venue: 'Pista', city: 'Lages', state: 'SC' })).json();
  await db.event.update({ where: { id: ev.id }, data: { status: 'PUBLISHED' } });
  const cat = (await org('POST', '/api/categories', { name: 'MX2' })).json();
  const ec = (await org('POST', `/api/events/${ev.id}/categories`, { categoryId: cat.id, modality: 'MOTOCROSS', entryFeeCents: 15000 })).json();
  const rulesUrl = `/api/events/${ev.id}/categories/${ec.id}/rules`;
  await org('PUT', rulesUrl, { config: MOTOCROSS_TEMPLATE });
  const version = await db.raceConfigVersion.findFirstOrThrow({ where: { eventCategoryId: ec.id } });
  const heat = (await org('POST', `/api/events/${ev.id}/heats`, { name: 'Bateria 1', eventCategoryIds: [ec.id] })).json();
  const pilot = await createUser(db, { email: `p${++pilots}@mxpro.test`, role: 'PILOT', name: 'Piloto 14' });
  const reg = await db.registration.create({
    data: { eventId: ev.id, eventCategoryId: ec.id, pilotId: pilot.id, raceNumber: '14', bike: 'Honda', entryFeeCents: 15000, status: 'CONFIRMED', confirmedAt: now },
  });
  return { ev, ec, rulesUrl, version, heat, reg, url: `/api/timekeeping/heats/${heat.id}/events` };
}
type S = Awaited<ReturnType<typeof setup>>;

function ev(s: S, type: string, at: number, extra: Record<string, unknown> = {}) {
  return {
    id: uuid(),
    heatId: s.heat.id,
    registrationId: type === 'LAP_PASS' ? s.reg.id : null,
    type,
    deviceTimestamp: at,
    source: 'MANUAL',
    deviceId: 'tablet-1',
    createdById: tkId,
    payload: {},
    ...extra,
  };
}
const start = (s: S, at = T0, ids?: string[]) => ev(s, 'HEAT_START', at, { payload: { configVersionIds: ids ?? [s.version.id] } });
const undo = (s: S, target: { id: string }, at: number) => ev(s, 'UNDO', at, { payload: { undoneEventId: target.id } });
const statusOf = async (s: S) => (await db.heat.findUniqueOrThrow({ where: { id: s.heat.id } })).status;
const audits = (s: S, action: string) => db.auditLog.findMany({ where: { entityId: s.heat.id, action } });

describe('deriveHeatStatus (pura)', () => {
  const e = (type: TimingEventInput['type'], id: string, t = 1, payload?: TimingEventInput['payload']): TimingEventInput => ({
    id,
    type,
    registrationId: type === 'LAP_PASS' ? 'r1' : null,
    deviceTimestamp: t,
    payload,
  });

  it('CANCELED não muda', () => {
    expect(deriveHeatStatus('CANCELED', [e('HEAT_START', 's'), e('FINISH_FLAG', 'f', 2)])).toBe('CANCELED');
  });
  it('bandeirada efetiva: FINISHED', () => {
    expect(deriveHeatStatus('IN_PROGRESS', [e('HEAT_START', 's'), e('FINISH_FLAG', 'f', 2)])).toBe('FINISHED');
  });
  it('largada efetiva sem bandeirada: IN_PROGRESS', () => {
    expect(deriveHeatStatus('SCHEDULED', [e('HEAT_START', 's')])).toBe('IN_PROGRESS');
  });
  it('bandeirada desfeita volta para IN_PROGRESS', () => {
    expect(deriveHeatStatus('FINISHED', [e('HEAT_START', 's'), e('FINISH_FLAG', 'f', 2), e('UNDO', 'u', 3, { undoneEventId: 'f' })])).toBe('IN_PROGRESS');
  });
  it('largada desfeita, sem passagens: volta para SCHEDULED', () => {
    expect(deriveHeatStatus('IN_PROGRESS', [e('HEAT_START', 's'), e('UNDO', 'u', 2, { undoneEventId: 's' })])).toBe('SCHEDULED');
  });
  it('sem largada mas com passagens: IN_PROGRESS', () => {
    expect(deriveHeatStatus('SCHEDULED', [e('LAP_PASS', 'l')])).toBe('IN_PROGRESS');
    expect(deriveHeatStatus('IN_PROGRESS', [e('HEAT_START', 's'), e('LAP_PASS', 'l', 2), e('UNDO', 'u', 3, { undoneEventId: 's' })])).toBe('IN_PROGRESS');
  });
  it('SCHEDULED sem nada efetivo continua SCHEDULED', () => {
    expect(deriveHeatStatus('SCHEDULED', [])).toBe('SCHEDULED');
  });
});

describe('status da bateria pelos lançamentos', () => {
  it('largada: IN_PROGRESS, 1 auditoria, e as regras da categoria ficam congeladas', async () => {
    const s = await setup();
    expect((await org('GET', s.rulesUrl)).json().frozen).toBe(false);
    const res = await tk('POST', s.url, { events: [start(s)] });
    expect(res.json().warnings).toEqual([]);
    expect(await statusOf(s)).toBe('IN_PROGRESS');
    const rows = await audits(s, 'heat.status.timing');
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ entityType: 'heat', userId: tkId, before: { status: 'SCHEDULED' }, after: { status: 'IN_PROGRESS' } });
    expect((await org('GET', s.rulesUrl)).json().frozen).toBe(true);
  });

  it('bandeirada: FINISHED; desfazer a bandeirada: volta a IN_PROGRESS', async () => {
    const s = await setup();
    await tk('POST', s.url, { events: [start(s)] });
    const flag = ev(s, 'FINISH_FLAG', T0 + 600_000);
    await tk('POST', s.url, { events: [flag] });
    expect(await statusOf(s)).toBe('FINISHED');
    await tk('POST', s.url, { events: [undo(s, flag, T0 + 601_000)] });
    expect(await statusOf(s)).toBe('IN_PROGRESS');
  });

  it('desfazer a largada sem passagens: volta a SCHEDULED', async () => {
    const s = await setup();
    const st = start(s);
    await tk('POST', s.url, { events: [st] });
    await tk('POST', s.url, { events: [undo(s, st, T0 + 1000)] });
    expect(await statusOf(s)).toBe('SCHEDULED');
  });

  it('reenviar o mesmo lote não cria auditoria nova', async () => {
    const s = await setup();
    const batch = { events: [start(s)] };
    await tk('POST', s.url, batch);
    await tk('POST', s.url, batch);
    expect(await audits(s, 'heat.status.timing')).toHaveLength(1);
  });

  it('evento aceito em bateria FINISHED continua gravado', async () => {
    const s = await setup();
    await tk('POST', s.url, { events: [start(s), ev(s, 'FINISH_FLAG', T0 + 600_000)] });
    const late = ev(s, 'LAP_PASS', T0 + 601_000);
    const res = await tk('POST', s.url, { events: [late] });
    expect(res.json().accepted).toEqual([late.id]);
    expect(await db.timingEvent.count({ where: { id: late.id } })).toBe(1);
    expect(await statusOf(s)).toBe('FINISHED');
  });

  it('versão das regras desatualizada na largada: warning CONFIG_CHANGED e auditoria', async () => {
    const s = await setup();
    const old = start(s);
    // Regras mudaram (versão 2) e o tablet ainda tem a antiga.
    const v2 = await db.raceConfigVersion.create({ data: { eventCategoryId: s.ec.id, version: 2, config: s.version.config as object } });
    const res = await tk('POST', s.url, { events: [old] });
    expect(res.json().warnings).toEqual([{ code: 'CONFIG_CHANGED', message: 'As regras mudaram depois que o tablet baixou a bateria.' }]);
    const rows = await audits(s, 'heat.start.config_mismatch');
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ userId: tkId, before: { configVersionIds: [s.version.id] }, after: { configVersionIds: [v2.id] } });
  });

  it('bateria inteira offline (largada e bandeirada no mesmo lote, SCHEDULED → FINISHED): também confere as regras', async () => {
    const s = await setup();
    const old = start(s);
    await db.raceConfigVersion.create({ data: { eventCategoryId: s.ec.id, version: 2, config: s.version.config as object } });
    const res = await tk('POST', s.url, { events: [old, ev(s, 'FINISH_FLAG', T0 + 600_000)] });
    expect(await statusOf(s)).toBe('FINISHED');
    expect(res.json().warnings).toEqual([{ code: 'CONFIG_CHANGED', message: 'As regras mudaram depois que o tablet baixou a bateria.' }]);
    expect(await audits(s, 'heat.start.config_mismatch')).toHaveLength(1);
  });

  it('versão em dia: sem warning nem auditoria de divergência', async () => {
    const s = await setup();
    const res = await tk('POST', s.url, { events: [start(s)] });
    expect(res.json().warnings).toEqual([]);
    expect(await audits(s, 'heat.start.config_mismatch')).toHaveLength(0);
  });

  it('dois tablets ao mesmo tempo (largada e bandeirada) terminam FINISHED', async () => {
    const s = await setup();
    const a = tk('POST', s.url, { events: [start(s)] });
    const b = tk('POST', s.url, { events: [ev(s, 'FINISH_FLAG', T0 + 600_000)] });
    await Promise.all([a, b]);
    expect(await statusOf(s)).toBe('FINISHED');
  });
});
