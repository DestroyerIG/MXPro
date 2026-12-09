import type { PrismaClient } from '@mxpro/db';
import { MOTOCROSS_TEMPLATE, type TimingEventInput } from '@mxpro/rules-engine';
import type { CategoryDaySummaryDto, LiveHeatDto } from '@mxpro/shared';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { actingAs, createUser, integrationApp, resetDb, testDb } from './db-helpers.ts';

/** Resultados do organizador (fase 6b, spec §5.1, §5.2, §5.3 e §5.7): categoria no dia, correções, vínculo e descarte. Banco real. */

let db: PrismaClient;
let app: Awaited<ReturnType<typeof integrationApp>>;
let org: Awaited<ReturnType<typeof actingAs>>;
let seq = 0;
let pilots = 0;
const now = new Date('2027-03-13T18:00:00Z');
const T0 = Date.parse('2027-03-13T15:00:00Z');
const DAY = '2027-03-13';
const REASON = 'Corte de pista na curva 3';

beforeAll(() => {
  db = testDb();
});
afterAll(async () => {
  await db.$disconnect();
});
beforeEach(async () => {
  await app?.close();
  await resetDb(db);
  // Sem cache: as passagens de pista deste teste são gravadas direto no banco.
  app = await integrationApp(db, {}, { now: () => now, liveOptions: { cacheTtlMs: 0 } });
  org = await actingAs(app, db, 'ORGANIZER');
});

const uuid = () => `019a8f00-0000-7000-8000-${String(++seq).padStart(12, '0')}`;

async function addCategory(evId: string, name: string) {
  const cat = (await org('POST', '/api/categories', { name })).json();
  const ec = (await org('POST', `/api/events/${evId}/categories`, { categoryId: cat.id, modality: 'MOTOCROSS', entryFeeCents: 15000 })).json();
  await org('PUT', `/api/events/${evId}/categories/${ec.id}/rules`, { config: MOTOCROSS_TEMPLATE });
  const version = await db.raceConfigVersion.findFirstOrThrow({ where: { eventCategoryId: ec.id } });
  return { cat, ec, version };
}

async function addPilot(evId: string, ecId: string, raceNumber: string, name: string) {
  const pilot = await createUser(db, { email: `piloto${++pilots}@mxpro.test`, role: 'PILOT', name });
  return db.registration.create({
    data: { eventId: evId, eventCategoryId: ecId, pilotId: pilot.id, raceNumber, bike: 'Honda CRF 250F', entryFeeCents: 15000, status: 'CONFIRMED', confirmedAt: now },
  });
}

/** MX2 com A(14) e B(22) no grid e C(33) fora dele; MX1 com D(7), fora da bateria. */
async function setup() {
  const ev = (await org('POST', '/api/events', { name: 'Etapa 2', startDate: '2027-03-13', endDate: '2027-03-14', venue: 'Pista', city: 'Lages', state: 'SC' })).json();
  await db.event.update({ where: { id: ev.id }, data: { status: 'PUBLISHED' } });
  const mx2 = await addCategory(ev.id, 'MX2');
  const mx1 = await addCategory(ev.id, 'MX1');
  const heat = (await org('POST', `/api/events/${ev.id}/heats`, { name: 'Bateria 1', eventCategoryIds: [mx2.ec.id] })).json();
  await db.heat.update({ where: { id: heat.id }, data: { scheduledAt: new Date(T0) } });
  const a = await addPilot(ev.id, mx2.ec.id, '14', 'Ricardo Martins');
  const b = await addPilot(ev.id, mx2.ec.id, '22', 'Bruno Costa');
  const c = await addPilot(ev.id, mx2.ec.id, '33', 'Carla Dias');
  const d = await addPilot(ev.id, mx1.ec.id, '7', 'Diego Souza');
  await db.gridPosition.createMany({
    data: [
      { heatId: heat.id, registrationId: a.id, position: 1 },
      { heatId: heat.id, registrationId: b.id, position: 2 },
    ],
  });
  const tk = await createUser(db, { email: 'tk@mxpro.test', role: 'TIMEKEEPER' });
  return { ev, mx2, mx1, heat, a, b, c, d, tkId: tk.id };
}
type S = Awaited<ReturnType<typeof setup>>;

async function put(s: S, heatId: string, type: TimingEventInput['type'], at: number, registrationId: string | null, payload: object = {}) {
  const id = uuid();
  await db.timingEvent.create({
    data: { id, heatId, registrationId, type, deviceTimestamp: new Date(at), source: 'MANUAL', deviceId: 'tablet-1', createdById: s.tkId, payload },
  });
  await db.heat.update({ where: { id: heatId }, data: { status: type === 'FINISH_FLAG' ? 'FINISHED' : 'IN_PROGRESS' } });
  return id;
}

/** Bateria corrida: A com 3 voltas, B com 2, #99 (não identificado) com 2 passagens; bandeirada no fim. */
async function runHeat(s: S, opts: { finish?: boolean; unknown?: boolean } = {}) {
  const heatId = s.heat.id;
  await put(s, heatId, 'HEAT_START', T0, null, { configVersionIds: [s.mx2.version.id, s.mx1.version.id] });
  await put(s, heatId, 'LAP_PASS', T0 + 60_000, s.a.id);
  await put(s, heatId, 'LAP_PASS', T0 + 62_000, s.b.id);
  if (opts.unknown !== false) {
    await put(s, heatId, 'LAP_PASS', T0 + 63_000, null, { raceNumber: '99' });
    await put(s, heatId, 'LAP_PASS', T0 + 125_000, null, { raceNumber: '99' });
  }
  await put(s, heatId, 'LAP_PASS', T0 + 120_000, s.a.id);
  await put(s, heatId, 'LAP_PASS', T0 + 130_000, s.b.id);
  await put(s, heatId, 'LAP_PASS', T0 + 181_000, s.a.id);
  if (opts.finish !== false) await put(s, heatId, 'FINISH_FLAG', T0 + 185_000, null);
}

const publicHeat = async (heatId: string) => (await app.inject({ method: 'GET', url: `/api/public/live/heats/${heatId}` })).json() as LiveHeatDto;
const publicRow = async (s: S, raceNumber: string) => (await publicHeat(s.heat.id)).categories.find((c) => c.categoryName === 'MX2')!.rows.find((r) => r.raceNumber === raceNumber);
const summaries = async (s: S) => (await org('GET', `/api/events/${s.ev.id}/results`)).json() as CategoryDaySummaryDto[];
const summaryOf = async (s: S, name: string) => (await summaries(s)).find((x) => x.categoryName === name)!;
const base = (s: S, heatId = s.heat.id) => `/api/events/${s.ev.id}/heats/${heatId}`;

describe('correções do organizador', () => {
  it('penalidade de 10 s com motivo: aparece no ao vivo público e fica na auditoria', async () => {
    const s = await setup();
    await runHeat(s);
    const res = await org('POST', `${base(s)}/corrections/penalty`, { registrationId: s.a.id, penaltyMs: 10_000, reason: REASON });
    expect(res.statusCode).toBe(201);
    const { accepted } = res.json() as { accepted: string[] };
    expect(accepted).toHaveLength(1);

    expect(await publicRow(s, '14')).toMatchObject({ penaltyMs: 10_000 });
    const saved = await db.timingEvent.findUniqueOrThrow({ where: { id: accepted[0]! } });
    expect(saved).toMatchObject({ type: 'PENALTY', registrationId: s.a.id, source: 'MANUAL', deviceId: 'painel', deviceTimestamp: now });
    expect(saved.payload).toEqual({ penaltyMs: 10_000, reason: REASON });

    const log = await db.auditLog.findFirstOrThrow({ where: { action: 'correction.penalty' } });
    expect(log).toMatchObject({ entityType: 'timing_event', entityId: accepted[0], reason: REASON });
    expect(log.before).toMatchObject({ position: 1, totalTimeMs: 181_000, penaltyMs: 0, status: 'CLASSIFIED' });
    expect(log.after).toMatchObject({ position: 1, totalTimeMs: 191_000, penaltyMs: 10_000, status: 'CLASSIFIED' });
  });

  it('sem motivo, motivo em branco ou curto demais: 422 REASON_REQUIRED', async () => {
    const s = await setup();
    await runHeat(s);
    for (const reason of [undefined, '   ', 'abcd']) {
      const res = await org('POST', `${base(s)}/corrections/penalty`, { registrationId: s.a.id, penaltyMs: 10_000, ...(reason === undefined ? {} : { reason }) });
      expect(res.statusCode).toBe(422);
      expect(res.json()).toEqual({ code: 'REASON_REQUIRED', message: 'Informe o motivo.' });
    }
    const dsq = await org('POST', `${base(s)}/corrections/dsq`, { registrationId: s.a.id });
    expect(dsq.statusCode).toBe(422);
    expect(dsq.json().code).toBe('REASON_REQUIRED');
    expect(await db.timingEvent.count({ where: { deviceId: 'painel' } })).toBe(0);
  });

  it('desclassificação: o piloto fica DSQ', async () => {
    const s = await setup();
    await runHeat(s);
    const res = await org('POST', `${base(s)}/corrections/dsq`, { registrationId: s.b.id, reason: REASON });
    expect(res.statusCode).toBe(201);
    expect(await publicRow(s, '22')).toMatchObject({ status: 'DSQ', position: null });
    expect(await db.auditLog.count({ where: { action: 'correction.dsq', reason: REASON } })).toBe(1);
  });

  it('desfazer a penalidade: penaltyMs volta a 0', async () => {
    const s = await setup();
    await runHeat(s);
    const [penaltyId] = (await org('POST', `${base(s)}/corrections/penalty`, { registrationId: s.a.id, penaltyMs: 10_000, reason: REASON })).json().accepted;
    const res = await org('POST', `${base(s)}/corrections/undo`, { eventId: penaltyId, reason: 'Penalidade lançada por engano' });
    expect(res.statusCode).toBe(201);
    expect(await publicRow(s, '14')).toMatchObject({ penaltyMs: 0 });
    const log = await db.auditLog.findFirstOrThrow({ where: { action: 'correction.undo' } });
    expect(log.before).toMatchObject({ penaltyMs: 10_000 });
    expect(log.after).toMatchObject({ penaltyMs: 0 });
  });

  it('desfazer um lançamento que não é desta bateria: 404', async () => {
    const s = await setup();
    await runHeat(s);
    const res = await org('POST', `${base(s)}/corrections/undo`, { eventId: '019a8f00-0000-7000-8000-999999999999', reason: REASON });
    expect(res.statusCode).toBe(404);
  });

  it('penalidade para inscrição de fora da bateria: 422 REGISTRATION_NOT_IN_HEAT', async () => {
    const s = await setup();
    await runHeat(s);
    const res = await org('POST', `${base(s)}/corrections/penalty`, { registrationId: s.d.id, penaltyMs: 10_000, reason: REASON });
    expect(res.statusCode).toBe(422);
    expect(res.json().code).toBe('REGISTRATION_NOT_IN_HEAT');
  });

  it('bateria de outro evento: 404 HEAT_NOT_FOUND', async () => {
    const s = await setup();
    await runHeat(s);
    const other = (await org('POST', '/api/events', { name: 'Etapa 3', startDate: '2027-04-13', endDate: '2027-04-14', venue: 'Pista', city: 'Lages', state: 'SC' })).json();
    const res = await org('POST', `/api/events/${other.id}/heats/${s.heat.id}/corrections/dsq`, { registrationId: s.a.id, reason: REASON });
    expect(res.statusCode).toBe(404);
    expect(res.json()).toEqual({ code: 'HEAT_NOT_FOUND', message: 'Bateria não encontrada.' });
  });

  it('SECRETARY e TIMEKEEPER: 403 em todas as rotas', async () => {
    const s = await setup();
    await runHeat(s);
    const routes: [string, string, object?][] = [
      ['GET', `/api/events/${s.ev.id}/results/${s.mx2.ec.id}/${DAY}`],
      ['POST', `${base(s)}/corrections/penalty`, { registrationId: s.a.id, penaltyMs: 10_000, reason: REASON }],
      ['POST', `${base(s)}/corrections/dsq`, { registrationId: s.a.id, reason: REASON }],
      ['POST', `${base(s)}/corrections/undo`, { eventId: s.a.id, reason: REASON }],
      ['POST', `${base(s)}/unidentified/link`, { raceNumber: '99', registrationId: s.c.id, reason: REASON }],
      ['POST', `${base(s)}/unidentified/discard`, { raceNumber: '99', reason: REASON }],
    ];
    for (const role of ['SECRETARY', 'TIMEKEEPER'] as const) {
      const as = await actingAs(app, db, role);
      for (const [method, url, body] of routes) {
        const res = await as(method as 'GET' | 'POST', url, body);
        expect(res.statusCode, `${role} ${method} ${url}`).toBe(403);
      }
    }
    // A lista é da equipe de secretaria (ela digita os tempos do enduro); o cronometrista não a lê.
    expect((await (await actingAs(app, db, 'TIMEKEEPER'))('GET', `/api/events/${s.ev.id}/results`)).statusCode).toBe(403);
    expect((await (await actingAs(app, db, 'SECRETARY'))('GET', `/api/events/${s.ev.id}/results`)).statusCode).toBe(200);
    expect(await db.timingEvent.count({ where: { deviceId: 'painel' } })).toBe(0);
  });

  it('auditoria falha depois do commit: 201, um só evento, auditoria sem o "depois" e o ao vivo avisado', async () => {
    const s = await setup();
    await runHeat(s);
    const notify = vi.spyOn(app.live, 'notifyHeatChanged');
    const create = vi.spyOn(app.db.auditLog, 'create').mockRejectedValueOnce(new Error('conexão perdida'));
    try {
      const res = await org('POST', `${base(s)}/corrections/penalty`, { registrationId: s.a.id, penaltyMs: 10_000, reason: REASON });
      expect(res.statusCode).toBe(201);
      const { accepted } = res.json() as { accepted: string[] };
      expect(await db.timingEvent.count({ where: { deviceId: 'painel' } })).toBe(1);
      expect(notify).toHaveBeenCalledWith(s.heat.id);
      const log = await db.auditLog.findFirstOrThrow({ where: { action: 'correction.penalty' } });
      expect(log).toMatchObject({ entityId: accepted[0], reason: REASON, after: { auditError: true } });
      expect(log.before).toMatchObject({ penaltyMs: 0 });
    } finally {
      create.mockRestore();
      notify.mockRestore();
    }
  });

  it('auditoria e a tentativa sem o "depois" falham: ainda 201 com um só evento e o ao vivo avisado', async () => {
    const s = await setup();
    await runHeat(s);
    const notify = vi.spyOn(app.live, 'notifyHeatChanged');
    const create = vi.spyOn(app.db.auditLog, 'create').mockRejectedValue(new Error('conexão perdida'));
    try {
      const res = await org('POST', `${base(s)}/corrections/dsq`, { registrationId: s.a.id, reason: REASON });
      expect(res.statusCode).toBe(201);
      expect(await db.timingEvent.count({ where: { deviceId: 'painel' } })).toBe(1);
      expect(notify).toHaveBeenCalledWith(s.heat.id);
    } finally {
      create.mockRestore();
      notify.mockRestore();
    }
    expect(await db.auditLog.count({ where: { action: 'correction.dsq' } })).toBe(0);
  });

  it('erro na correção (422): o ao vivo também é avisado, sem gravar nada', async () => {
    const s = await setup();
    await runHeat(s);
    const notify = vi.spyOn(app.live, 'notifyHeatChanged');
    try {
      const res = await org('POST', `${base(s)}/corrections/penalty`, { registrationId: s.a.id, penaltyMs: 10_000, reason: '' });
      expect(res.statusCode).toBe(422);
      expect(notify).toHaveBeenCalledWith(s.heat.id);
    } finally {
      notify.mockRestore();
    }
    expect(await db.timingEvent.count({ where: { deviceId: 'painel' } })).toBe(0);
  });
});

describe('passagens não identificadas', () => {
  it('vincular #99 a uma inscrição de outra categoria (fora da bateria): 422', async () => {
    const s = await setup();
    await runHeat(s);
    const res = await org('POST', `${base(s)}/unidentified/link`, { raceNumber: '99', registrationId: s.d.id, reason: REASON });
    expect(res.statusCode).toBe(422);
    expect(res.json()).toEqual({ code: 'REGISTRATION_NOT_IN_HEAT', message: 'Essa inscrição não é de uma categoria desta bateria.' });
  });

  it('vincular #99 a C: C entra com as voltas e a pendência some', async () => {
    const s = await setup();
    await runHeat(s);
    expect((await summaryOf(s, 'MX2')).unresolvedCount).toBe(1);

    const res = await org('POST', `${base(s)}/unidentified/link`, { raceNumber: '99', registrationId: s.c.id, reason: 'Número trocado na placa' });
    expect(res.statusCode).toBe(201);
    const [linkId] = res.json().accepted;
    const link = await db.timingEvent.findUniqueOrThrow({ where: { id: linkId } });
    const unknownIds = (await db.timingEvent.findMany({ where: { heatId: s.heat.id, registrationId: null, type: 'LAP_PASS' }, select: { id: true } })).map((e) => e.id);
    expect(link).toMatchObject({ type: 'LINK', registrationId: s.c.id, deviceId: 'painel' });
    expect((link.payload as { linkedEventIds: string[] }).linkedEventIds.sort()).toEqual(unknownIds.sort());

    expect(await publicRow(s, '33')).toMatchObject({ laps: 2 });
    expect((await summaryOf(s, 'MX2')).unresolvedCount).toBe(0);
    const log = await db.auditLog.findFirstOrThrow({ where: { action: 'unidentified.link' } });
    expect(log).toMatchObject({ entityType: 'timing_event', entityId: linkId, reason: 'Número trocado na placa' });
    expect(log.after).toMatchObject({ laps: 2 });
  });

  it('vincular só cita passagens não identificadas: um número sem pendência é 422 NOTHING_TO_LINK', async () => {
    const s = await setup();
    await runHeat(s);
    // #14 existe, mas as passagens dele já são identificadas: nada para vincular.
    for (const path of ['link', 'discard']) {
      const res = await org('POST', `${base(s)}/unidentified/${path}`, { raceNumber: '14', registrationId: s.c.id, reason: REASON });
      expect(res.statusCode).toBe(422);
      expect(res.json()).toEqual({ code: 'NOTHING_TO_LINK', message: 'Não há passagens não identificadas com esse número.' });
    }
  });

  it('descartar #99: a pendência some e as voltas não vão para ninguém', async () => {
    const s = await setup();
    await runHeat(s);
    const before = await publicHeat(s.heat.id);
    const res = await org('POST', `${base(s)}/unidentified/discard`, { raceNumber: '99', reason: 'Passagem de piloto de treino' });
    expect(res.statusCode).toBe(201);
    expect(res.json().accepted).toHaveLength(2);
    const undos = await db.timingEvent.findMany({ where: { heatId: s.heat.id, type: 'UNDO' } });
    expect(undos.map((u) => (u.payload as { reason: string }).reason)).toEqual(['Passagem de piloto de treino', 'Passagem de piloto de treino']);

    expect((await summaryOf(s, 'MX2')).unresolvedCount).toBe(0);
    const after = await publicHeat(s.heat.id);
    expect(after.categories[0]!.rows).toEqual(before.categories[0]!.rows);
    expect(after.categories[0]!.rows.some((r) => r.raceNumber === '99' || r.raceNumber === '33')).toBe(false);
    expect(await db.auditLog.count({ where: { action: 'unidentified.discard', reason: 'Passagem de piloto de treino' } })).toBe(1);
  });

  it('bateria mista MX1+MX2 com #99 não identificado: as duas categorias têm a pendência', async () => {
    const s = await setup();
    await db.heatCategory.create({ data: { heatId: s.heat.id, eventCategoryId: s.mx1.ec.id, eventId: s.ev.id } });
    await runHeat(s);
    expect((await summaryOf(s, 'MX1')).unresolvedCount).toBe(1);
    expect((await summaryOf(s, 'MX2')).unresolvedCount).toBe(1);
  });
});

describe('categoria no dia', () => {
  it('lista uma entrada por categoria e dia, em ordem de dia e nome', async () => {
    const s = await setup();
    await db.heatCategory.create({ data: { heatId: s.heat.id, eventCategoryId: s.mx1.ec.id, eventId: s.ev.id } });
    const h2 = (await org('POST', `/api/events/${s.ev.id}/heats`, { name: 'Bateria 2', eventCategoryIds: [s.mx2.ec.id] })).json();
    await db.heat.update({ where: { id: h2.id }, data: { scheduledAt: new Date(T0 + 86_400_000) } });
    const list = await summaries(s);
    expect(list.map((x) => [x.day, x.categoryName])).toEqual([
      ['2027-03-13', 'MX1'],
      ['2027-03-13', 'MX2'],
      ['2027-03-14', 'MX2'],
    ]);
    expect(list[1]).toMatchObject({ eventCategoryId: s.mx2.ec.id, categoryId: s.mx2.cat.id, modality: 'MOTOCROSS', state: 'PENDING', heatsFinished: 0, heatsTotal: 1, current: null, lateEventCount: 0, heatsChanged: false });
  });

  it('o detalhe fica PENDING com bateria em andamento e READY com todas encerradas ou canceladas', async () => {
    const s = await setup();
    await runHeat(s, { finish: false });
    const h2 = (await org('POST', `/api/events/${s.ev.id}/heats`, { name: 'Bateria 2', eventCategoryIds: [s.mx2.ec.id] })).json();
    await db.heat.update({ where: { id: h2.id }, data: { scheduledAt: new Date(T0 + 3_600_000) } });
    const detail = async () => (await org('GET', `/api/events/${s.ev.id}/results/${s.mx2.ec.id}/${DAY}`)).json();

    let d = await detail();
    expect(d.summary).toMatchObject({ state: 'PENDING', heatsFinished: 0, heatsTotal: 2, unresolvedCount: 1 });

    await put(s, s.heat.id, 'FINISH_FLAG', T0 + 185_000, null);
    expect((await detail()).summary.state).toBe('PENDING'); // a Bateria 2 ainda não correu

    await db.heat.update({ where: { id: h2.id }, data: { status: 'CANCELED' } });
    d = await detail();
    expect(d.summary).toMatchObject({ state: 'READY', heatsFinished: 1, heatsTotal: 1 });
    expect(d.heats).toHaveLength(1);
    expect(d.heats[0].heat).toMatchObject({ id: s.heat.id, status: 'FINISHED' });
    expect(d.heats[0].people).toEqual(
      expect.arrayContaining([
        { registrationId: s.a.id, raceNumber: '14', fullName: 'Ricardo Martins', team: null, categoryId: s.mx2.cat.id },
        // C não está no grid, mas é uma inscrição da categoria: pode receber um vínculo.
        { registrationId: s.c.id, raceNumber: '33', fullName: 'Carla Dias', team: null, categoryId: s.mx2.cat.id },
      ]),
    );
    expect(d.heats[0].people.some((p: { registrationId: string }) => p.registrationId === s.d.id)).toBe(false);
    // A revisão leva a inscrição de cada linha (o nº pode repetir na categoria); o ao vivo público, não.
    const rows = d.heats[0].categories[0].rows as { raceNumber: string; registrationId?: string }[];
    expect(rows.find((r) => r.raceNumber === '14')?.registrationId).toBe(s.a.id);
    expect(d.unresolved).toEqual([expect.objectContaining({ heatId: s.heat.id, raceNumber: '99' })]);
    expect(d.day).toMatchObject({ categoryId: s.mx2.cat.id, day: DAY, heatIds: [s.heat.id], provisional: false });
    expect(d.day.rows[0]).toMatchObject({ raceNumber: '14', position: 1 });
    expect(d.revisions).toEqual([]);
    // Desfazíveis: as passagens identificadas de A e B (as não identificadas são descartadas pelo quadro próprio).
    expect(d.events).toHaveLength(5);
    expect(d.events[0]).toMatchObject({ heatId: s.heat.id, type: 'LAP_PASS', registrationId: s.a.id, raceNumber: '14', at: T0 + 60_000, reason: null });
  });

  it('categoria de outro evento ou dia inválido: 404/400', async () => {
    const s = await setup();
    expect((await org('GET', `/api/events/${s.ev.id}/results/${s.mx2.cat.id}/${DAY}`)).statusCode).toBe(404);
    expect((await org('GET', `/api/events/${s.ev.id}/results/${s.mx2.ec.id}/2027-02-30`)).statusCode).toBe(400);
  });
});

describe('bloqueio por oficialização', () => {
  async function officialize(s: S, reopened = false) {
    const user = await db.user.findFirstOrThrow({ where: { role: 'ORGANIZER' } });
    await db.officialResult.create({
      data: {
        eventId: s.ev.id,
        eventCategoryId: s.mx2.ec.id,
        day: DAY,
        revision: 1,
        officializedAt: now,
        officializedById: user.id,
        eventCount: 0,
        // Linha montada à mão (o #99 pendente impediria oficializar pela rota): basta o que o aviso lê.
        snapshot: { schemaVersion: 1, heats: [] },
        ...(reopened ? { reopenedAt: now, reopenedById: user.id, reopenReason: 'Reaberta para correção' } : {}),
      },
    });
  }

  it('categoria OFFICIAL no dia: correções e vínculo dão 409; descarte continua permitido', async () => {
    const s = await setup();
    await runHeat(s);
    await officialize(s);
    expect((await summaryOf(s, 'MX2')).state).toBe('OFFICIAL');

    const blocked: [string, object][] = [
      ['corrections/penalty', { registrationId: s.a.id, penaltyMs: 10_000, reason: REASON }],
      ['corrections/dsq', { registrationId: s.a.id, reason: REASON }],
      ['unidentified/link', { raceNumber: '99', registrationId: s.c.id, reason: REASON }],
    ];
    const lap = await db.timingEvent.findFirstOrThrow({ where: { heatId: s.heat.id, registrationId: s.a.id, type: 'LAP_PASS' } });
    blocked.push(['corrections/undo', { eventId: lap.id, reason: REASON }]);
    for (const [path, body] of blocked) {
      const res = await org('POST', `${base(s)}/${path}`, body);
      expect(res.statusCode, path).toBe(409);
      expect(res.json()).toEqual({ code: 'CATEGORY_DAY_OFFICIAL', message: 'Esta categoria já foi oficializada neste dia. Reabra para corrigir.' });
    }
    const discard = await org('POST', `${base(s)}/unidentified/discard`, { raceNumber: '99', reason: REASON });
    expect(discard.statusCode).toBe(201);
  });

  it('revisão reaberta: volta a READY e aceita correções; o detalhe lista a revisão', async () => {
    const s = await setup();
    await runHeat(s);
    await officialize(s, true);
    const summary = await summaryOf(s, 'MX2');
    expect(summary.state).toBe('READY');
    expect(summary.current).toMatchObject({ revision: 1, officializedBy: 'Usuário de Teste', reopenReason: 'Reaberta para correção' });
    const res = await org('POST', `${base(s)}/corrections/penalty`, { registrationId: s.a.id, penaltyMs: 5_000, reason: REASON });
    expect(res.statusCode).toBe(201);
    const d = (await org('GET', `/api/events/${s.ev.id}/results/${s.mx2.ec.id}/${DAY}`)).json();
    expect(d.revisions).toEqual([expect.objectContaining({ revision: 1, officializedAt: now.getTime(), reopenedAt: now.getTime() })]);
  });
});
