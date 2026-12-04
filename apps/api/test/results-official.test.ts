import type { PrismaClient } from '@mxpro/db';
import { MOTOCROSS_TEMPLATE, type TimingEventInput } from '@mxpro/rules-engine';
import type { CategoryDaySummaryDto, LiveDayDto, LiveEventDto, LiveHeatDto, OfficialSnapshot } from '@mxpro/shared';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildOfficialPdfDoc } from '../src/results/official-pdf.ts';
import { actingAs, createUser, integrationApp, resetDb, testDb } from './db-helpers.ts';

/** Oficializar e reabrir a categoria no dia (fase 6b, spec §5.4 e §5.5): revisões, corte, aviso e ao vivo com o oficial. Banco real. */

let db: PrismaClient;
let app: Awaited<ReturnType<typeof integrationApp>>;
let org: Awaited<ReturnType<typeof actingAs>>;
let seq = 0;
let pilots = 0;
const now = new Date('2027-03-13T18:00:00Z');
const T0 = Date.parse('2027-03-13T15:00:00Z');
const DAY = '2027-03-13';
const REASON = 'Corte de pista na curva 3';
const REOPEN = 'Recurso aceito pela direção de prova';

beforeAll(() => {
  db = testDb();
});
afterAll(async () => {
  await db.$disconnect();
});
beforeEach(async () => {
  await app?.close();
  await resetDb(db);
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

/** MX2 com A(14) e B(22) no grid; MX1 com D(7), fora da bateria. */
async function setup() {
  const ev = (await org('POST', '/api/events', { name: 'Etapa 2', startDate: '2027-03-13', endDate: '2027-03-14', venue: 'Pista', city: 'Lages', state: 'SC' })).json();
  await db.event.update({ where: { id: ev.id }, data: { status: 'PUBLISHED' } });
  const mx2 = await addCategory(ev.id, 'MX2');
  const mx1 = await addCategory(ev.id, 'MX1');
  const heat = (await org('POST', `/api/events/${ev.id}/heats`, { name: 'Bateria 1', eventCategoryIds: [mx2.ec.id] })).json();
  await db.heat.update({ where: { id: heat.id }, data: { scheduledAt: new Date(T0) } });
  const a = await addPilot(ev.id, mx2.ec.id, '14', 'Ricardo Martins');
  const b = await addPilot(ev.id, mx2.ec.id, '22', 'Bruno Costa');
  const d = await addPilot(ev.id, mx1.ec.id, '7', 'Diego Souza');
  await db.gridPosition.createMany({
    data: [
      { heatId: heat.id, registrationId: a.id, position: 1 },
      { heatId: heat.id, registrationId: b.id, position: 2 },
    ],
  });
  const tk = await createUser(db, { email: 'tk@mxpro.test', role: 'TIMEKEEPER' });
  const orgId = (await db.user.findFirstOrThrow({ where: { role: 'ORGANIZER' } })).id;
  return { ev, mx2, mx1, heat, a, b, d, tkId: tk.id, orgId };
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

/** Bateria corrida: A com 3 voltas, B com 2 (e #99 não identificado se `unknown`); bandeirada no fim. */
async function runHeat(s: S, opts: { finish?: boolean; unknown?: boolean } = {}) {
  const heatId = s.heat.id;
  await put(s, heatId, 'HEAT_START', T0, null, { configVersionIds: [s.mx2.version.id, s.mx1.version.id] });
  await put(s, heatId, 'LAP_PASS', T0 + 60_000, s.a.id);
  await put(s, heatId, 'LAP_PASS', T0 + 62_000, s.b.id);
  if (opts.unknown) await put(s, heatId, 'LAP_PASS', T0 + 63_000, null, { raceNumber: '99' });
  await put(s, heatId, 'LAP_PASS', T0 + 120_000, s.a.id);
  await put(s, heatId, 'LAP_PASS', T0 + 130_000, s.b.id);
  await put(s, heatId, 'LAP_PASS', T0 + 181_000, s.a.id);
  if (opts.finish !== false) await put(s, heatId, 'FINISH_FLAG', T0 + 185_000, null);
}

const officializeUrl = (s: S) => `/api/events/${s.ev.id}/results/${s.mx2.ec.id}/${DAY}/officialize`;
const reopenUrl = (s: S, id: string) => `/api/events/${s.ev.id}/official-results/${id}/reopen`;
const publicDayRes = (s: S) => app.inject({ method: 'GET', url: `/api/public/live/events/${s.ev.id}/categories/${s.mx2.cat.id}/day?dia=${DAY}` });
const publicDay = async (s: S) => (await publicDayRes(s)).json() as LiveDayDto;
const publicEvent = async (s: S) => (await app.inject({ method: 'GET', url: `/api/public/live/events/${s.ev.id}` })).json() as LiveEventDto;
const publicHeat = async (heatId: string) => (await app.inject({ method: 'GET', url: `/api/public/live/heats/${heatId}` })).json() as LiveHeatDto;
const summaryOf = async (s: S, name = 'MX2') =>
  ((await org('GET', `/api/events/${s.ev.id}/results`)).json() as CategoryDaySummaryDto[]).find((x) => x.categoryName === name && x.day === DAY)!;
const officialize = (s: S) => org('POST', officializeUrl(s));

describe('oficializar', () => {
  it('bateria em andamento: 409 CATEGORY_DAY_NOT_READY', async () => {
    const s = await setup();
    await runHeat(s, { finish: false });
    const res = await officialize(s);
    expect(res.statusCode).toBe(409);
    expect(res.json()).toEqual({ code: 'CATEGORY_DAY_NOT_READY', message: 'Ainda há baterias desta categoria em andamento neste dia.' });
    expect(await db.officialResult.count()).toBe(0);
  });

  it('#99 pendente: 409 UNRESOLVED_PASSES com a lista', async () => {
    const s = await setup();
    await runHeat(s, { unknown: true });
    const res = await officialize(s);
    expect(res.statusCode).toBe(409);
    const body = res.json();
    expect(body).toMatchObject({ code: 'UNRESOLVED_PASSES', message: 'Há passagens não identificadas nesta categoria.' });
    expect(body.details).toEqual([expect.objectContaining({ heatId: s.heat.id, heatName: 'Bateria 1', raceNumber: '99' })]);
    expect((await summaryOf(s)).unresolvedCount).toBe(body.details.length);
    expect(await db.officialResult.count()).toBe(0);
  });

  it('caminho feliz: revisão 1, auditoria e o snapshot igual à rota pública do dia', async () => {
    const s = await setup();
    await runHeat(s);
    await org('POST', `/api/events/${s.ev.id}/heats/${s.heat.id}/corrections/penalty`, { registrationId: s.b.id, penaltyMs: 10_000, reason: REASON });
    const before = await publicDay(s);
    expect(before).toMatchObject({ provisional: false, official: null });

    const res = await officialize(s);
    expect(res.statusCode).toBe(201);
    const dto = res.json();
    expect(dto).toEqual({
      id: expect.any(String),
      revision: 1,
      officializedAt: now.getTime(),
      officializedBy: 'Usuário de Teste',
      reopenedAt: null,
      reopenedBy: null,
      reopenReason: null,
    });

    const row = await db.officialResult.findUniqueOrThrow({ where: { id: dto.id } });
    expect(row).toMatchObject({ eventId: s.ev.id, eventCategoryId: s.mx2.ec.id, day: DAY, revision: 1, officializedById: s.orgId, eventCount: 8 });
    const lastReceived = await db.timingEvent.aggregate({ where: { heatId: s.heat.id }, _max: { serverReceivedAt: true } });
    expect(row.lastEventReceivedAt).toEqual(lastReceived._max.serverReceivedAt);

    const snap = row.snapshot as unknown as OfficialSnapshot;
    expect(snap).toMatchObject({
      schemaVersion: 1,
      event: { id: s.ev.id, name: 'Etapa 2' },
      category: { eventCategoryId: s.mx2.ec.id, categoryId: s.mx2.cat.id, name: 'MX2' },
      day: DAY,
    });
    expect(snap.dayStandings.map((r) => [r.position, r.raceNumber, r.totalPoints])).toEqual(before.rows.map((r) => [r.position, r.raceNumber, r.totalPoints]));
    expect(snap.dayStandings.map((r) => r.heats)).toEqual(before.rows.map((r) => r.heats));
    expect(snap.heats).toHaveLength(1);
    expect(snap.heats[0]).toMatchObject({ heatId: s.heat.id, name: 'Bateria 1', startedAt: T0, flagAt: T0 + 185_000, configVersionId: s.mx2.version.id });
    expect(snap.heats[0]!.rows[0]).toMatchObject({ position: 1, raceNumber: '14', fullName: 'Ricardo Martins', bike: 'Honda CRF 250F', laps: 3, points: 25 });
    expect(snap.heats[0]!.rows[1]).toMatchObject({ raceNumber: '22', penaltyMs: 10_000, points: 22 });
    expect(snap.corrections).toEqual([
      { heatId: s.heat.id, heatName: 'Bateria 1', raceNumber: '22', fullName: 'Bruno Costa', kind: 'PENALTY', penaltyMs: 10_000, reason: REASON, at: now.getTime() },
    ]);

    const log = await db.auditLog.findFirstOrThrow({ where: { action: 'official.publish' } });
    expect(log).toMatchObject({ entityType: 'official_result', entityId: dto.id, userId: s.orgId });

    // A rota pública serve o congelado: mesmo conteúdo, agora com o selo oficial.
    expect(await publicDay(s)).toEqual({ ...before, provisional: false, official: { revision: 1, officializedAt: now.getTime() } });
    expect((await publicEvent(s)).officials).toEqual([{ categoryId: s.mx2.cat.id, day: DAY, revision: 1 }]);
    expect(await summaryOf(s)).toMatchObject({ state: 'OFFICIAL', current: { revision: 1 }, lateEventCount: 0, heatsChanged: false });
  });

  it('penalidade e DSQ lançadas pela pista sem motivo entram nas correções com "Registrada na pista" (e no PDF)', async () => {
    const s = await setup();
    await runHeat(s, { finish: false });
    // O tablet manda só `{ penaltyMs }` (penalidade padrão) e o DSQ sem payload.
    await put(s, s.heat.id, 'PENALTY', T0 + 182_000, s.b.id, { penaltyMs: 10_000 });
    await put(s, s.heat.id, 'DSQ', T0 + 183_000, s.a.id, { reason: '   ' });
    await put(s, s.heat.id, 'FINISH_FLAG', T0 + 185_000, null);

    const res = await officialize(s);
    expect(res.statusCode).toBe(201);
    const snap = (await db.officialResult.findUniqueOrThrow({ where: { id: res.json().id } })).snapshot as unknown as OfficialSnapshot;
    expect(snap.corrections).toEqual([
      { heatId: s.heat.id, heatName: 'Bateria 1', raceNumber: '22', fullName: 'Bruno Costa', kind: 'PENALTY', penaltyMs: 10_000, reason: 'Registrada na pista', at: T0 + 182_000 },
      { heatId: s.heat.id, heatName: 'Bateria 1', raceNumber: '14', fullName: 'Ricardo Martins', kind: 'DSQ', penaltyMs: null, reason: 'Registrada na pista', at: T0 + 183_000 },
    ]);
    const pdf = JSON.stringify(
      buildOfficialPdfDoc(snap, { revision: 1, officializedAt: now.getTime(), reopened: false, supersededBy: null }, { brandName: 'MXPro', primaryColor: '#E8590C', logo: null, nameMode: 'FULL_NAME' }),
    );
    expect(pdf).toContain('Registrada na pista');
    expect(pdf).toContain('+10 s');
  });

  it('duas chamadas ao mesmo tempo: uma 201, uma 409 e uma só linha no banco', async () => {
    const s = await setup();
    await runHeat(s);
    const results = await Promise.all([officialize(s), officialize(s)]);
    expect(results.map((r) => r.statusCode).sort()).toEqual([201, 409]);
    expect(results.find((r) => r.statusCode === 409)!.json().code).toBe('CATEGORY_DAY_OFFICIAL');
    expect(await db.officialResult.count()).toBe(1);
    expect(await db.auditLog.count({ where: { action: 'official.publish' } })).toBe(1);
  });

  it('já oficial: 409 CATEGORY_DAY_OFFICIAL; categoria de outro evento: 404', async () => {
    const s = await setup();
    await runHeat(s);
    expect((await officialize(s)).statusCode).toBe(201);
    const again = await officialize(s);
    expect(again.statusCode).toBe(409);
    expect(again.json()).toEqual({ code: 'CATEGORY_DAY_OFFICIAL', message: 'Esta categoria já foi oficializada neste dia. Reabra para corrigir.' });
    expect((await org('POST', `/api/events/${s.ev.id}/results/${s.mx2.cat.id}/${DAY}/officialize`)).statusCode).toBe(404);
  });

  it('lote atrasado da pista depois de oficializar: o dia público continua o congelado e o painel avisa 1 evento', async () => {
    const s = await setup();
    await runHeat(s);
    const liveBefore = (await publicHeat(s.heat.id)).categories[0]!;
    expect(liveBefore.official).toBeNull();
    expect((await officialize(s)).statusCode).toBe(201);
    const frozen = await publicDay(s);
    const frozenHeat = (await publicHeat(s.heat.id)).categories[0]!;
    // A bateria passa a mostrar as linhas congeladas: as mesmas do ao vivo, sem a última volta (não congelada).
    expect(frozenHeat.official).toEqual({ revision: 1 });
    expect(frozenHeat.rows).toEqual(liveBefore.rows.map((r) => ({ ...r, lastLapMs: null })));

    // B completa a 3ª volta depois da bandeirada: o lançamento chega agora.
    const late = await org('POST', `/api/timekeeping/heats/${s.heat.id}/events`, {
      events: [{ id: uuid(), heatId: s.heat.id, registrationId: s.b.id, type: 'LAP_PASS', deviceTimestamp: T0 + 190_000, source: 'MANUAL', deviceId: 'tablet-1', createdById: s.orgId, payload: {} }],
    });
    expect(late.json().accepted).toHaveLength(1);

    // O evento é gravado, mas nem a bateria nem o dia oficial mudam no público.
    expect((await publicHeat(s.heat.id)).categories[0]).toEqual(frozenHeat);
    expect(await publicDay(s)).toEqual(frozen);
    expect(await summaryOf(s)).toMatchObject({ state: 'OFFICIAL', lateEventCount: 1, heatsChanged: false });
  });

  it('evento de outra categoria numa bateria mista não entra no corte da MX2', async () => {
    const s = await setup();
    await db.heatCategory.create({ data: { heatId: s.heat.id, eventCategoryId: s.mx1.ec.id, eventId: s.ev.id } });
    await db.gridPosition.create({ data: { heatId: s.heat.id, registrationId: s.d.id, position: 3 } });
    await runHeat(s);
    expect((await officialize(s)).statusCode).toBe(201);
    await put(s, s.heat.id, 'LAP_PASS', T0 + 200_000, s.d.id);
    await db.heat.update({ where: { id: s.heat.id }, data: { status: 'FINISHED' } });
    expect((await summaryOf(s, 'MX2')).lateEventCount).toBe(0);
    // Na bateria mista, só a MX2 está congelada: a MX1 continua ao vivo e já mostra a volta de D.
    const heat = await publicHeat(s.heat.id);
    expect(heat.categories.find((c) => c.categoryName === 'MX1')).toMatchObject({ official: null, rows: [expect.objectContaining({ raceNumber: '7', laps: 1 })] });
    expect(heat.categories.find((c) => c.categoryName === 'MX2')!.official).toEqual({ revision: 1 });
    await put(s, s.heat.id, 'LAP_PASS', T0 + 201_000, s.a.id);
    await db.heat.update({ where: { id: s.heat.id }, data: { status: 'FINISHED' } });
    expect((await summaryOf(s, 'MX2')).lateEventCount).toBe(1);
  });

  it('corrigir uma categoria OFFICIAL: 409 CATEGORY_DAY_OFFICIAL', async () => {
    const s = await setup();
    await runHeat(s);
    expect((await officialize(s)).statusCode).toBe(201);
    const res = await org('POST', `/api/events/${s.ev.id}/heats/${s.heat.id}/corrections/penalty`, { registrationId: s.a.id, penaltyMs: 10_000, reason: REASON });
    expect(res.statusCode).toBe(409);
    expect(res.json().code).toBe('CATEGORY_DAY_OFFICIAL');
  });

  it('iniciais no público: a rota do dia oficial mostra iniciais e o snapshot guarda o nome completo', async () => {
    const s = await setup();
    await runHeat(s);
    const { id } = (await officialize(s)).json();
    // Trocada DEPOIS de oficializar: a forma pública é aplicada na saída, pela configuração vigente.
    await db.settings.create({ data: { id: 1, brandName: 'MX', primaryColor: '#cc0000', publicNameDisplay: 'INITIALS' } });
    const day = await publicDay(s);
    expect(day.official).not.toBeNull();
    expect(day.rows.map((r) => r.displayName)).toEqual(['R. M.', 'B. C.']);
    const snap = (await db.officialResult.findUniqueOrThrow({ where: { id } })).snapshot as unknown as OfficialSnapshot;
    expect(snap.dayStandings.map((r) => r.fullName)).toEqual(['Ricardo Martins', 'Bruno Costa']);
  });

  it('as rotas públicas do dia e da bateria oficiais não têm moto, nome completo, e-mail, telefone nem CPF', async () => {
    const s = await setup();
    await runHeat(s);
    await officialize(s);
    const res = await publicDayRes(s);
    expect(res.json().official).not.toBeNull();
    const heatRes = await app.inject({ method: 'GET', url: `/api/public/live/heats/${s.heat.id}` });
    expect(heatRes.json().categories[0].official).toEqual({ revision: 1 });
    for (const body of [res.body, heatRes.body]) {
      for (const forbidden of ['Honda', 'bike', 'fullName', '@mxpro.test', 'email', 'phone', 'cpf', 'birth']) expect(body).not.toContain(forbidden);
    }
  });

  it('o barramento manda `official` ao oficializar e ao reabrir', async () => {
    const s = await setup();
    await runHeat(s);
    const got: [string, unknown][] = [];
    const unsubscribe = app.live.subscribe(s.ev.id, (event, data) => got.push([event, data]));
    const officials = () => got.filter(([event]) => event === 'official');
    /** Revisão oficial da MX2 na última mensagem `heat` recebida (o recálculo é assíncrono: espera chegar). */
    const heatOfficial = (expected: { revision: number } | null) =>
      vi.waitFor(() => {
        const last = got.filter(([event]) => event === 'heat').at(-1)?.[1] as LiveHeatDto | undefined;
        expect(last?.categories[0]?.official).toEqual(expected);
      });
    const { id } = (await officialize(s)).json();
    expect(officials()).toEqual([['official', { categoryId: s.mx2.cat.id, day: DAY }]]);
    await heatOfficial({ revision: 1 });
    expect((await org('POST', reopenUrl(s, id), { reason: REOPEN })).statusCode).toBe(200);
    expect(officials()).toEqual([
      ['official', { categoryId: s.mx2.cat.id, day: DAY }],
      ['official', { categoryId: s.mx2.cat.id, day: DAY }],
    ]);
    await heatOfficial(null);
    unsubscribe();
  });

  it('cancelar uma bateria depois de oficializar: heatsChanged', async () => {
    const s = await setup();
    await runHeat(s);
    await officialize(s);
    await db.heat.update({ where: { id: s.heat.id }, data: { status: 'CANCELED' } });
    expect(await summaryOf(s)).toMatchObject({ state: 'OFFICIAL', heatsChanged: true });
  });

  it('bateria nova no dia depois de oficializar: continua OFFICIAL (não PENDING), com heatsChanged', async () => {
    const s = await setup();
    await runHeat(s);
    await officialize(s);
    const h2 = (await org('POST', `/api/events/${s.ev.id}/heats`, { name: 'Bateria 2', eventCategoryIds: [s.mx2.ec.id] })).json();
    await db.heat.update({ where: { id: h2.id }, data: { scheduledAt: new Date(T0 + 3_600_000) } });
    const summary = await summaryOf(s);
    expect(summary).toMatchObject({ state: 'OFFICIAL', heatsChanged: true, lateEventCount: 0 });
    const detail = (await org('GET', `/api/events/${s.ev.id}/results/${s.mx2.ec.id}/${DAY}`)).json();
    expect(detail.summary.state).toBe('OFFICIAL');
  });

  it('a lista de resultados é da equipe: SECRETARY lê (200), PILOT leva 403, e o detalhe segue só do organizador', async () => {
    const s = await setup();
    const secretary = await actingAs(app, db, 'SECRETARY');
    expect((await secretary('GET', `/api/events/${s.ev.id}/results`)).statusCode).toBe(200);
    expect((await secretary('GET', `/api/events/${s.ev.id}/results/${s.mx2.ec.id}/${DAY}`)).statusCode).toBe(403);
    const pilot = await actingAs(app, db, 'PILOT');
    expect((await pilot('GET', `/api/events/${s.ev.id}/results`)).statusCode).toBe(403);
  });

  it('SECRETARY e TIMEKEEPER: 403 em oficializar e reabrir', async () => {
    const s = await setup();
    await runHeat(s);
    const { id } = (await officialize(s)).json();
    for (const role of ['SECRETARY', 'TIMEKEEPER'] as const) {
      const as = await actingAs(app, db, role);
      expect((await as('POST', officializeUrl(s))).statusCode).toBe(403);
      expect((await as('POST', reopenUrl(s, id), { reason: REOPEN })).statusCode).toBe(403);
    }
  });
});

describe('reabrir', () => {
  it('sem motivo ou curto: 422; com motivo: volta ao provisório; oficializar de novo gera a revisão 2', async () => {
    const s = await setup();
    await runHeat(s);
    const first = (await officialize(s)).json();

    for (const body of [{}, { reason: '   ' }, { reason: 'curto' }]) {
      const res = await org('POST', reopenUrl(s, first.id), body);
      expect(res.statusCode).toBe(422);
      expect(res.json()).toEqual({ code: 'REASON_REQUIRED', message: 'Informe o motivo.' });
    }

    const res = await org('POST', reopenUrl(s, first.id), { reason: REOPEN });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ id: first.id, revision: 1, reopenedAt: now.getTime(), reopenedBy: 'Usuário de Teste', reopenReason: REOPEN });
    expect(await db.auditLog.count({ where: { action: 'official.reopen', entityId: first.id, reason: REOPEN } })).toBe(1);

    expect((await publicDay(s)).official).toBeNull();
    expect((await publicEvent(s)).officials).toEqual([]);
    // A bateria volta ao ao vivo: sem selo e com a última volta de novo.
    const liveAgain = (await publicHeat(s.heat.id)).categories[0]!;
    expect(liveAgain.official).toBeNull();
    expect(liveAgain.rows.find((r) => r.raceNumber === '14')!.lastLapMs).not.toBeNull();
    expect((await summaryOf(s)).state).toBe('READY');

    // Reabrir de novo a mesma revisão: já não é a vigente.
    const again = await org('POST', reopenUrl(s, first.id), { reason: REOPEN });
    expect(again.statusCode).toBe(409);
    expect(again.json()).toEqual({ code: 'NOT_OFFICIAL', message: 'Esta categoria não está oficializada neste dia.' });

    const second = await officialize(s);
    expect(second.statusCode).toBe(201);
    expect(second.json().revision).toBe(2);
    const rows = await db.officialResult.findMany({ orderBy: { revision: 'asc' } });
    expect(rows.map((r) => [r.revision, r.reopenedAt?.getTime() ?? null])).toEqual([
      [1, now.getTime()],
      [2, null],
    ]);
    expect((await publicDay(s)).official).toEqual({ revision: 2, officializedAt: now.getTime() });
  });

  it('revisão inexistente ou de outro evento: 404 OFFICIAL_NOT_FOUND', async () => {
    const s = await setup();
    await runHeat(s);
    const { id } = (await officialize(s)).json();
    const missing = await org('POST', reopenUrl(s, '019a8f00-0000-7000-8000-999999999999'), { reason: REOPEN });
    expect(missing.statusCode).toBe(404);
    expect(missing.json()).toEqual({ code: 'OFFICIAL_NOT_FOUND', message: 'Resultado oficial não encontrado.' });
    const other = (await org('POST', '/api/events', { name: 'Etapa 3', startDate: '2027-04-13', endDate: '2027-04-14', venue: 'Pista', city: 'Lages', state: 'SC' })).json();
    expect((await org('POST', `/api/events/${other.id}/official-results/${id}/reopen`, { reason: REOPEN })).statusCode).toBe(404);
  });
});
