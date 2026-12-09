import type { PrismaClient } from '@mxpro/db';
import { MOTOCROSS_TEMPLATE, type TimingEventInput, computeHeatResult } from '@mxpro/rules-engine';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { computeLiveHeat, resolveHeat } from '../src/live/live-heat.service.ts';
import { actingAs, createUser, integrationApp, resetDb, testDb } from './db-helpers.ts';

/** Classificação ao vivo de uma bateria (fase 6a, spec §5.1 e §5.2). Banco real. */

let db: PrismaClient;
let app: Awaited<ReturnType<typeof integrationApp>>;
let org: Awaited<ReturnType<typeof actingAs>>;
let seq = 0;
let pilots = 0;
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
});

const uuid = () => `019a8f00-0000-7000-8000-${String(++seq).padStart(12, '0')}`;

async function addCategory(evId: string, name: string, config: object = MOTOCROSS_TEMPLATE) {
  const cat = (await org('POST', '/api/categories', { name })).json();
  const ec = (await org('POST', `/api/events/${evId}/categories`, { categoryId: cat.id, modality: 'MOTOCROSS', entryFeeCents: 15000 })).json();
  await org('PUT', `/api/events/${evId}/categories/${ec.id}/rules`, { config });
  const version = await db.raceConfigVersion.findFirstOrThrow({ where: { eventCategoryId: ec.id } });
  return { cat, ec, version };
}

async function addPilot(evId: string, ecId: string, raceNumber: string, name: string, team: string | null = null) {
  const pilot = await createUser(db, { email: `piloto${++pilots}@mxpro.test`, role: 'PILOT', name });
  return db.registration.create({
    data: { eventId: evId, eventCategoryId: ecId, pilotId: pilot.id, raceNumber, bike: 'Honda CRF 250F', team, entryFeeCents: 15000, status: 'CONFIRMED', confirmedAt: now },
  });
}

async function setup(opts: { scheduledAt?: string } = {}) {
  const ev = (await org('POST', '/api/events', { name: 'Etapa 2', startDate: '2027-03-13', endDate: '2027-03-14', venue: 'Pista', city: 'Lages', state: 'SC' })).json();
  await db.event.update({ where: { id: ev.id }, data: { status: 'PUBLISHED' } });
  const mx2 = await addCategory(ev.id, 'MX2');
  const heat = (await org('POST', `/api/events/${ev.id}/heats`, { name: 'Bateria 1', eventCategoryIds: [mx2.ec.id] })).json();
  if (opts.scheduledAt) await db.heat.update({ where: { id: heat.id }, data: { scheduledAt: new Date(opts.scheduledAt) } });
  const a = await addPilot(ev.id, mx2.ec.id, '14', 'Ricardo Martins da Silva', 'Equipe Alfa');
  const b = await addPilot(ev.id, mx2.ec.id, '22', 'Bruno Costa');
  await db.gridPosition.createMany({
    data: [
      { heatId: heat.id, registrationId: b.id, position: 1 },
      { heatId: heat.id, registrationId: a.id, position: 2 },
    ],
  });
  const tk = await createUser(db, { email: 'tk@mxpro.test', role: 'TIMEKEEPER' });
  return { ev, mx2, heat, a, b, tkId: tk.id };
}
type S = Awaited<ReturnType<typeof setup>>;

async function put(s: S, type: TimingEventInput['type'], at: number, registrationId: string | null, payload: object = {}) {
  await db.timingEvent.create({
    data: { id: uuid(), heatId: s.heat.id, registrationId, type, deviceTimestamp: new Date(at), source: 'MANUAL', deviceId: 'tablet-1', createdById: s.tkId, payload },
  });
}
const startHeat = (s: S, at = T0, ids?: string[]) => put(s, 'HEAT_START', at, null, { configVersionIds: ids ?? [s.mx2.version.id] });
const lap = (s: S, reg: { id: string }, at: number) => put(s, 'LAP_PASS', at, reg.id);

describe('computeLiveHeat', () => {
  it('é igual ao computeHeatResult chamado direto: posições, voltas e gap', async () => {
    const s = await setup();
    await startHeat(s);
    await lap(s, s.a, T0 + 60_000);
    await lap(s, s.b, T0 + 62_000);
    await lap(s, s.a, T0 + 120_000);
    await lap(s, s.b, T0 + 130_000);
    await lap(s, s.a, T0 + 181_000);

    const dto = (await computeLiveHeat(db, s.heat.id, 7, now))!;
    const rows = await db.timingEvent.findMany({ where: { heatId: s.heat.id } });
    const direct = computeHeatResult({
      config: MOTOCROSS_TEMPLATE,
      startedAt: T0,
      entries: [s.a, s.b].map((r) => ({ registrationId: r.id, categoryId: s.mx2.ec.id })),
      events: rows.map((r) => ({ id: r.id, type: r.type, registrationId: r.registrationId, deviceTimestamp: r.deviceTimestamp.getTime(), payload: r.payload as TimingEventInput['payload'] })),
    });

    expect(dto.version).toBe(7);
    expect(dto.updatedAt).toBe(now.getTime());
    expect(dto.heat).toMatchObject({ id: s.heat.id, eventId: s.ev.id, name: 'Bateria 1', status: 'IN_PROGRESS', startedAt: T0, finished: false, flagAt: null });
    const cat = dto.categories[0]!;
    expect(cat.categoryId).toBe(s.mx2.cat.id);
    expect(cat.categoryName).toBe('MX2');
    expect(cat.unavailable).toBe(false);
    expect(cat.totalLaps).toBeNull();
    expect(cat.leaderLaps).toBe(3);
    const engineRows = direct.categories[0]!.rows;
    expect(cat.rows.map((r) => [r.position, r.laps, r.gap, r.totalTimeMs])).toEqual(engineRows.map((r) => [r.position, r.laps, r.gap, r.totalTimeMs]));
    expect(cat.rows[0]).toMatchObject({ position: 1, raceNumber: '14', displayName: 'Ricardo Martins da Silva', team: 'Equipe Alfa', laps: 3, lastLapMs: 61_000, bestLapMs: 60_000, gap: { type: 'LEADER' } });
    expect(cat.rows[1]).toMatchObject({ position: 2, raceNumber: '22', laps: 2, lastLapMs: 68_000, gap: { type: 'LAPS', laps: 1 } });
  });

  it('a config citada no HEAT_START (v1) prevalece sobre uma v2 criada depois', async () => {
    const s = await setup();
    // v2 aceita voltas de 10 s; a v1 (45 s de volta mínima) descarta a passagem de 30 s.
    await db.raceConfigVersion.create({ data: { eventCategoryId: s.mx2.ec.id, version: 2, config: { ...MOTOCROSS_TEMPLATE, minLapMs: 10_000 } } });
    await startHeat(s);
    await lap(s, s.a, T0 + 30_000);
    const row = (await computeLiveHeat(db, s.heat.id, 1, now))!.categories[0]!.rows.find((r) => r.raceNumber === '14')!;
    expect(row.laps).toBe(0);
    expect(row.status).toBe('DNS');
  });

  it('sem largada usa a versão mais alta em silêncio (sem aviso)', async () => {
    const s = await setup();
    const warnings: object[] = [];
    const dto = (await computeLiveHeat(db, s.heat.id, 1, now, { warn: (o) => warnings.push(o), error: () => undefined }))!;
    expect(dto.categories[0]!.unavailable).toBe(false);
    expect(warnings).toEqual([]);
  });

  it('largada que não cita a versão de uma categoria: usa a mais alta e avisa uma vez', async () => {
    const s = await setup();
    const mx1 = await addCategory(s.ev.id, 'MX1');
    await db.heatCategory.create({ data: { heatId: s.heat.id, eventCategoryId: mx1.ec.id, eventId: s.ev.id } });
    await startHeat(s); // cita só a versão da MX2
    const warnings: object[] = [];
    const dto = (await computeLiveHeat(db, s.heat.id, 1, now, { warn: (o) => warnings.push(o), error: () => undefined }))!;
    expect(dto.categories.every((c) => !c.unavailable)).toBe(true);
    expect(warnings).toEqual([expect.objectContaining({ configFallback: true, eventCategoryId: mx1.ec.id })]);
  });

  it('bandeirada automática em bateria mista: heat.flagAt é a mais cedo, qualquer que seja a ordem', async () => {
    const s = await setup();
    const fixed = { ...MOTOCROSS_TEMPLATE, finish: { type: 'FIXED_LAPS', laps: 1 } };
    await db.raceConfigVersion.update({ where: { id: s.mx2.version.id }, data: { config: fixed } });
    const mx1 = await addCategory(s.ev.id, 'MX1', fixed);
    await db.heatCategory.create({ data: { heatId: s.heat.id, eventCategoryId: mx1.ec.id, eventId: s.ev.id } });
    const c = await addPilot(s.ev.id, mx1.ec.id, '7', 'Carla Dias');
    await db.gridPosition.create({ data: { heatId: s.heat.id, registrationId: c.id, position: 3 } });
    await startHeat(s, T0, [s.mx2.version.id, mx1.version.id]);
    await lap(s, s.a, T0 + 90_000); // MX2 completa a volta depois
    await lap(s, c, T0 + 60_000); // MX1 completa antes
    const flagAt = async () => (await computeLiveHeat(db, s.heat.id, 1, now))!.heat.flagAt;
    expect(await flagAt()).toBe(T0 + 60_000);
    // Inverte a ordem de leitura das categorias no banco: o resultado não pode mudar.
    await db.heatCategory.delete({ where: { heatId_eventCategoryId: { heatId: s.heat.id, eventCategoryId: mx1.ec.id } } });
    await db.heatCategory.create({ data: { heatId: s.heat.id, eventCategoryId: mx1.ec.id, eventId: s.ev.id } });
    expect(await flagAt()).toBe(T0 + 60_000);
  });

  it('sem largada: ordem do grid, tudo DNS, day vem do horário previsto', async () => {
    const s = await setup({ scheduledAt: '2027-03-13T13:00:00Z' });
    const dto = (await computeLiveHeat(db, s.heat.id, 1, now))!;
    expect(dto.heat).toMatchObject({ status: 'SCHEDULED', startedAt: null, scheduledAt: Date.parse('2027-03-13T13:00:00Z'), day: '2027-03-13', finished: false, flagAt: null });
    expect(dto.categories[0]!.rows).toEqual([
      expect.objectContaining({ raceNumber: '22', position: null, laps: 0, status: 'DNS', gap: null }),
      expect.objectContaining({ raceNumber: '14', position: null, laps: 0, status: 'DNS', gap: null }),
    ]);
  });

  it('sem grid (opcional): confirmados das categorias da bateria pela ordem do nº', async () => {
    const s = await setup();
    await db.gridPosition.deleteMany({ where: { heatId: s.heat.id } });
    const dto = (await computeLiveHeat(db, s.heat.id, 1, now))!;
    expect(dto.categories[0]!.rows.map((r) => r.raceNumber)).toEqual(['14', '22']);
    expect(dto.categories[0]!.rows[0]).not.toHaveProperty('registrationId'); // público: sem id da inscrição
  });

  it('sem largada e sem horário previsto: day nulo', async () => {
    const s = await setup();
    expect((await computeLiveHeat(db, s.heat.id, 1, now))!.heat.day).toBeNull();
  });

  it('DSQ e penalidade aparecem em status e penaltyMs', async () => {
    const s = await setup();
    await startHeat(s);
    await lap(s, s.a, T0 + 60_000);
    await lap(s, s.b, T0 + 61_000);
    await put(s, 'PENALTY', T0 + 62_000, s.a.id, { penaltyMs: 10_000 });
    await put(s, 'DSQ', T0 + 63_000, s.b.id);
    const rows = (await computeLiveHeat(db, s.heat.id, 1, now))!.categories[0]!.rows;
    expect(rows.find((r) => r.raceNumber === '14')).toMatchObject({ status: 'CLASSIFIED', penaltyMs: 10_000 });
    expect(rows.find((r) => r.raceNumber === '22')).toMatchObject({ status: 'DSQ', position: null });
  });

  it('bandeirada e nº fixo de voltas: finished, flagAt e totalLaps', async () => {
    const s = await setup();
    await db.raceConfigVersion.update({ where: { id: s.mx2.version.id }, data: { config: { ...MOTOCROSS_TEMPLATE, finish: { type: 'FIXED_LAPS', laps: 5 } } } });
    await startHeat(s);
    await lap(s, s.a, T0 + 60_000);
    await put(s, 'FINISH_FLAG', T0 + 70_000, null);
    const dto = (await computeLiveHeat(db, s.heat.id, 1, now))!;
    expect(dto.categories[0]!.totalLaps).toBe(5);
    expect(dto.heat.flagAt).toBe(T0 + 70_000);
    expect(dto.heat.finished).toBe(true);
  });

  it('INITIALS vale para o nome e o JSON não traz e-mail nem moto do piloto', async () => {
    const s = await setup();
    await db.settings.create({ data: { id: 1, brandName: 'MX', primaryColor: '#cc0000', publicNameDisplay: 'INITIALS' } });
    await startHeat(s);
    await lap(s, s.a, T0 + 60_000);
    const dto = (await computeLiveHeat(db, s.heat.id, 1, now))!;
    expect(dto.categories[0]!.rows.map((r) => r.displayName).sort()).toEqual(['B. C.', 'R. M. S.']);
    const json = JSON.stringify(dto);
    // O modelo de dados do piloto não guarda telefone nem CPF; conferimos o que existe (e-mail, moto) e o nome completo.
    for (const secret of ['piloto1@mxpro.test', 'piloto2@mxpro.test', 'Honda CRF 250F', 'Ricardo', 'Martins', 'Costa']) expect(json).not.toContain(secret);
  });

  it('bateria mista: categoria sem grid vem com rows vazio e a outra preenchida', async () => {
    const s = await setup();
    const mx1 = await addCategory(s.ev.id, 'MX1');
    await db.heatCategory.create({ data: { heatId: s.heat.id, eventCategoryId: mx1.ec.id, eventId: s.ev.id } });
    await startHeat(s, T0, [s.mx2.version.id, mx1.version.id]);
    await lap(s, s.a, T0 + 60_000);
    const cats = (await computeLiveHeat(db, s.heat.id, 1, now))!.categories;
    expect(cats.map((c) => c.categoryName)).toEqual(['MX1', 'MX2']);
    expect(cats[0]).toMatchObject({ rows: [], unavailable: false, leaderLaps: 0 });
    expect(cats[1]!.rows).toHaveLength(2);
  });

  it('config inválida deixa só aquela categoria indisponível', async () => {
    const s = await setup();
    const mx1 = await addCategory(s.ev.id, 'MX1');
    await db.heatCategory.create({ data: { heatId: s.heat.id, eventCategoryId: mx1.ec.id, eventId: s.ev.id } });
    await db.raceConfigVersion.update({ where: { id: mx1.version.id }, data: { config: { schemaVersion: 1, modality: 'MOTOCROSS' } } });
    const pilot = await addPilot(s.ev.id, mx1.ec.id, '7', 'Carla Dias');
    await db.gridPosition.create({ data: { heatId: s.heat.id, registrationId: pilot.id, position: 3 } });
    await startHeat(s, T0, [s.mx2.version.id, mx1.version.id]);
    const errors: object[] = [];
    const cats = (await computeLiveHeat(db, s.heat.id, 1, now, { warn: () => undefined, error: (o) => errors.push(o) }))!.categories;
    expect(cats[0]).toMatchObject({ categoryName: 'MX1', unavailable: true, rows: [] });
    expect(cats[1]).toMatchObject({ categoryName: 'MX2', unavailable: false });
    expect(cats[1]!.rows).toHaveLength(2);
    expect(errors).toHaveLength(1);
  });

  it('evento DRAFT, bateria cancelada ou inexistente: null', async () => {
    const s = await setup();
    await db.event.update({ where: { id: s.ev.id }, data: { status: 'DRAFT' } });
    expect(await computeLiveHeat(db, s.heat.id, 1, now)).toBeNull();
    await db.event.update({ where: { id: s.ev.id }, data: { status: 'FINISHED' } });
    expect(await computeLiveHeat(db, s.heat.id, 1, now)).not.toBeNull();
    await db.heat.update({ where: { id: s.heat.id }, data: { status: 'CANCELED' } });
    expect(await computeLiveHeat(db, s.heat.id, 1, now)).toBeNull();
    expect(await computeLiveHeat(db, '019a8f00-0000-7000-8000-ffffffffffff', 1, now)).toBeNull();
  });

  it('largada às 23:50 em São Paulo: day é o dia local, não o UTC', async () => {
    const s = await setup();
    const at = Date.parse('2027-03-14T02:50:00Z');
    await startHeat(s, at);
    const dto = (await computeLiveHeat(db, s.heat.id, 1, now))!;
    expect(dto.heat.day).toBe('2027-03-13');
  });
});

describe('vínculos e inscritos fora do grid', () => {
  const link = (s: S, at: number, reg: { id: string }, ids: string[]) => put(s, 'LINK', at, reg.id, { linkedEventIds: ids, reason: 'Número digitado errado' });
  async function offGrid(s: S) {
    return addPilot(s.ev.id, s.mx2.ec.id, '33', 'Carla Dias', 'Equipe Beta');
  }
  async function unidentified(s: S, at: number, number = '99') {
    const id = uuid();
    await db.timingEvent.create({
      data: { id, heatId: s.heat.id, registrationId: null, type: 'LAP_PASS', deviceTimestamp: new Date(at), source: 'MANUAL', deviceId: 'tablet-1', createdById: s.tkId, payload: { raceNumber: number } },
    });
    return id;
  }

  it('inscrito da categoria fora do grid, identificado pela pista, aparece com as voltas', async () => {
    const s = await setup();
    const c = await offGrid(s);
    await startHeat(s);
    await put(s, 'LAP_PASS', T0 + 60_000, c.id, { raceNumber: '33' });
    await put(s, 'LAP_PASS', T0 + 120_000, c.id, { raceNumber: '33' });
    const rows = (await computeLiveHeat(db, s.heat.id, 1, now))!.categories[0]!.rows;
    expect(rows).toHaveLength(3);
    expect(rows.find((r) => r.raceNumber === '33')).toMatchObject({ laps: 2, displayName: 'Carla Dias', team: 'Equipe Beta' });
  });

  it('passagens #99 vinculadas a C (fora do grid): C aparece e unresolved fica vazio', async () => {
    const s = await setup();
    const c = await offGrid(s);
    await startHeat(s);
    const e1 = await unidentified(s, T0 + 60_000);
    const e2 = await unidentified(s, T0 + 125_000);
    await link(s, T0 + 200_000, c, [e1, e2]);
    const resolved = (await resolveHeat(db, s.heat.id))!;
    expect(resolved.unresolved).toEqual([]);
    expect(resolved.people.get(c.id)).toMatchObject({ fullName: 'Carla Dias', bike: 'Honda CRF 250F', raceNumber: '33' });
    const rows = (await computeLiveHeat(db, s.heat.id, 1, now))!.categories[0]!.rows;
    expect(rows.find((r) => r.raceNumber === '33')).toMatchObject({ laps: 2 });
  });

  it('sem LINK: unresolved traz o grupo #99 com os eventIds', async () => {
    const s = await setup();
    await startHeat(s);
    const e1 = await unidentified(s, T0 + 60_000);
    const e2 = await unidentified(s, T0 + 125_000);
    const resolved = (await resolveHeat(db, s.heat.id))!;
    expect(resolved.unresolved).toEqual([
      { heatId: s.heat.id, heatName: 'Bateria 1', raceNumber: '99', eventIds: [e1, e2], firstAt: T0 + 60_000, lastAt: T0 + 125_000 },
    ]);
  });

  it('UNDO de todas as passagens #99 (descarte): unresolved vazio', async () => {
    const s = await setup();
    await startHeat(s);
    const e1 = await unidentified(s, T0 + 60_000);
    const e2 = await unidentified(s, T0 + 125_000);
    await put(s, 'UNDO', T0 + 200_000, null, { undoneEventId: e1 });
    await put(s, 'UNDO', T0 + 200_001, null, { undoneEventId: e2 });
    expect((await resolveHeat(db, s.heat.id))!.unresolved).toEqual([]);
  });

  it('o DTO público não traz fullName nem bike', async () => {
    const s = await setup();
    const c = await offGrid(s);
    await startHeat(s);
    await put(s, 'LAP_PASS', T0 + 60_000, c.id, { raceNumber: '33' });
    const json = JSON.stringify((await computeLiveHeat(db, s.heat.id, 1, now))!);
    expect(json).not.toContain('fullName');
    expect(json).not.toContain('bike');
    expect(json).not.toContain('Honda CRF 250F');
  });
});
