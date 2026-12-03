import type { PrismaClient } from '@mxpro/db';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { ingestTimingBatch } from '../src/timing/timing-events.service.ts';
import { actingAs, createUser, integrationApp, resetDb, testDb } from './db-helpers.ts';

/** Recebimento idempotente dos lançamentos da pista (fase 5, spec §5.1 e §5.3). */

let db: PrismaClient;
let app: Awaited<ReturnType<typeof integrationApp>>;
let org: Awaited<ReturnType<typeof actingAs>>;
let tk: Awaited<ReturnType<typeof actingAs>>;
let tkId: string;
let now: Date;
let pilots = 0;
let seq = 0;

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
  tkId = (await db.user.findFirstOrThrow({ where: { role: 'TIMEKEEPER' } })).id;
});

const uuid = () => `019a8f00-0000-7000-8000-${String(++seq).padStart(12, '0')}`;

async function category(eventId: string, name: string) {
  const cat = (await org('POST', '/api/categories', { name })).json();
  return (await org('POST', `/api/events/${eventId}/categories`, { categoryId: cat.id, modality: 'MOTOCROSS', entryFeeCents: 15000 })).json();
}

async function register(eventId: string, ecId: string, raceNumber: string, status: 'CONFIRMED' | 'CANCELED' = 'CONFIRMED') {
  const pilot = await createUser(db, { email: `p${++pilots}@mxpro.test`, role: 'PILOT', name: `Piloto ${raceNumber}` });
  return db.registration.create({
    data: { eventId, eventCategoryId: ecId, pilotId: pilot.id, raceNumber, bike: 'Honda', entryFeeCents: 15000, status, confirmedAt: now },
  });
}

async function setup() {
  const ev = (await org('POST', '/api/events', { name: 'Etapa 2', startDate: '2027-03-13', endDate: '2027-03-13', venue: 'Pista', city: 'Lages', state: 'SC' })).json();
  await db.event.update({ where: { id: ev.id }, data: { status: 'PUBLISHED' } });
  const mx2 = await category(ev.id, 'MX2');
  const mx1 = await category(ev.id, 'MX1');
  const heat = (await org('POST', `/api/events/${ev.id}/heats`, { name: 'Bateria 1', eventCategoryIds: [mx2.id] })).json();
  const r1 = await register(ev.id, mx2.id, '14');
  const r2 = await register(ev.id, mx2.id, '27');
  const other = await register(ev.id, mx1.id, '99');
  return { ev, mx2, mx1, heat, r1, r2, other, url: `/api/timekeeping/heats/${heat.id}/events` };
}

function lap(s: { heat: { id: string } }, registrationId: string | null, at: number, extra: Record<string, unknown> = {}) {
  return {
    id: uuid(),
    heatId: s.heat.id,
    registrationId,
    type: 'LAP_PASS',
    deviceTimestamp: at,
    source: 'MANUAL',
    deviceId: 'tablet-1',
    createdById: tkId,
    payload: {},
    ...extra,
  };
}

const T0 = Date.parse('2027-03-13T15:00:00Z');

describe('POST /api/timekeeping/heats/:heatId/events', () => {
  it('lote válido: tudo accepted, serverReceivedAt = agora do servidor e serverNow', async () => {
    const s = await setup();
    const events = [lap(s, s.r1.id, T0 + 1000), lap(s, s.r2.id, T0 + 2000)];
    const res = await tk('POST', s.url, { events });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ accepted: events.map((e) => e.id), rejected: [], warnings: [], serverNow: now.getTime() });
    const rows = await db.timingEvent.findMany({ where: { heatId: s.heat.id }, orderBy: { deviceTimestamp: 'asc' } });
    expect(rows).toHaveLength(2);
    expect(rows[0]!.serverReceivedAt.getTime()).toBe(now.getTime());
    expect(rows[0]!.deviceTimestamp.getTime()).toBe(T0 + 1000);
    expect(rows[0]!.createdById).toBe(tkId);
  });

  it('o mesmo lote duas vezes: 2ª resposta com tudo accepted e o banco com 1 linha cada', async () => {
    const s = await setup();
    const events = [lap(s, s.r1.id, T0 + 1000), lap(s, s.r2.id, T0 + 2000)];
    await tk('POST', s.url, { events });
    const firstArrival = now.getTime();
    now = new Date(now.getTime() + 60_000);
    const again = await tk('POST', s.url, { events });
    expect(again.json().accepted).toEqual(events.map((e) => e.id));
    expect(again.json().rejected).toEqual([]);
    expect(await db.timingEvent.count()).toBe(2);
    // Não regrava: o serverReceivedAt continua o da 1ª chegada.
    const rows = await db.timingEvent.findMany();
    expect(rows.every((r) => r.serverReceivedAt.getTime() === firstArrival)).toBe(true);
  });

  it('id repetido dentro do mesmo lote grava uma vez', async () => {
    const s = await setup();
    const e = lap(s, s.r1.id, T0 + 1000);
    const res = await tk('POST', s.url, { events: [e, e] });
    expect(res.json().accepted).toEqual([e.id]);
    expect(await db.timingEvent.count()).toBe(1);
  });

  it('lote fora de ordem grava tudo', async () => {
    const s = await setup();
    const events = [lap(s, s.r1.id, T0 + 3000), lap(s, s.r1.id, T0 + 1000), lap(s, s.r1.id, T0 + 2000)];
    const res = await tk('POST', s.url, { events });
    expect(res.json().accepted).toHaveLength(3);
    expect(await db.timingEvent.count()).toBe(3);
  });

  it('WRONG_USER, WRONG_HEAT e NOT_IN_HEAT rejeitam sem gravar; os bons do lote entram', async () => {
    const s = await setup();
    const good = lap(s, s.r1.id, T0 + 1000);
    const wrongUser = lap(s, s.r1.id, T0 + 2000, { createdById: uuid() });
    const wrongHeat = lap(s, s.r1.id, T0 + 3000, { heatId: uuid() });
    const notInHeat = lap(s, s.other.id, T0 + 4000);
    const res = await tk('POST', s.url, { events: [good, wrongUser, wrongHeat, notInHeat] });
    expect(res.statusCode).toBe(200);
    expect(res.json().accepted).toEqual([good.id]);
    expect(res.json().rejected).toEqual([
      { id: wrongUser.id, code: 'WRONG_USER' },
      { id: wrongHeat.id, code: 'WRONG_HEAT' },
      { id: notInHeat.id, code: 'NOT_IN_HEAT' },
    ]);
    expect(await db.timingEvent.count()).toBe(1);
  });

  it('inscrição cancelada depois ainda é aceita (nunca recusar o piloto por isso)', async () => {
    const s = await setup();
    await db.registration.update({ where: { id: s.r2.id }, data: { status: 'CANCELED' } });
    const e = lap(s, s.r2.id, T0 + 1000);
    expect((await tk('POST', s.url, { events: [e] })).json().accepted).toEqual([e.id]);
  });

  it('evento individual inválido com id uuid: rejected INVALID; os demais entram', async () => {
    const s = await setup();
    const good = lap(s, s.r1.id, T0 + 1000);
    const bad = lap(s, s.r1.id, T0 + 2000, { deviceTimestamp: 1.5 });
    const res = await tk('POST', s.url, { events: [good, bad] });
    expect(res.statusCode).toBe(200);
    expect(res.json().accepted).toEqual([good.id]);
    expect(res.json().rejected).toEqual([{ id: bad.id, code: 'INVALID' }]);
  });

  it('deviceTimestamp absurdo vira INVALID individual (lote não cai em 500) e os demais entram', async () => {
    const s = await setup();
    const good = lap(s, s.r1.id, T0 + 1000);
    const huge = lap(s, s.r1.id, 9_000_000_000_000_000);
    const res = await tk('POST', s.url, { events: [huge, good] });
    expect(res.statusCode).toBe(200);
    expect(res.json().accepted).toEqual([good.id]);
    expect(res.json().rejected).toEqual([{ id: huge.id, code: 'INVALID' }]);
  });

  it('deviceTimestamp logo depois de 31/12/9999 vira INVALID (não 500, que travaria a fila da bateria)', async () => {
    const s = await setup();
    const max = Date.UTC(9999, 11, 31, 23, 59, 59, 999);
    const atMax = lap(s, s.r1.id, max);
    const above = lap(s, s.r1.id, max + 1);
    const year10k = lap(s, s.r1.id, Date.UTC(10_000, 0, 1));
    const res = await tk('POST', s.url, { events: [atMax, above, year10k] });
    expect(res.statusCode).toBe(200);
    expect(res.json().accepted).toEqual([atMax.id]);
    expect(res.json().rejected).toEqual([{ id: above.id, code: 'INVALID' }, { id: year10k.id, code: 'INVALID' }]);
  });

  it('UNDO que aponta para evento de OUTRA bateria vira INVALID; para evento desta bateria (ou ainda desconhecido) entra', async () => {
    const s = await setup();
    const heat2 = (await org('POST', `/api/events/${s.ev.id}/heats`, { name: 'Bateria 2', eventCategoryIds: [s.mx2.id] })).json();
    const foreign = lap({ heat: heat2 }, s.r1.id, T0 + 1000);
    await tk('POST', `/api/timekeeping/heats/${heat2.id}/events`, { events: [foreign] });
    const mine = lap(s, s.r1.id, T0 + 1000);
    await tk('POST', s.url, { events: [mine] });
    const bad = lap(s, s.r1.id, T0 + 2000, { type: 'UNDO', payload: { undoneEventId: foreign.id } });
    const good = lap(s, s.r1.id, T0 + 2000, { type: 'UNDO', payload: { undoneEventId: mine.id } });
    const sameBatch = lap(s, s.r2.id, T0 + 3000);
    const undoSameBatch = lap(s, s.r2.id, T0 + 3500, { type: 'UNDO', payload: { undoneEventId: sameBatch.id } });
    const res = await tk('POST', s.url, { events: [bad, good, sameBatch, undoSameBatch] });
    expect(res.json().rejected).toEqual([{ id: bad.id, code: 'INVALID' }]);
    expect(res.json().accepted).toEqual([good.id, sameBatch.id, undoSameBatch.id]);
    expect(await db.timingEvent.findUnique({ where: { id: bad.id } })).toBeNull();
  });

  it('duas requisições simultâneas com o mesmo lote: ambas 200, tudo accepted e uma linha por id', async () => {
    const s = await setup();
    const events = Array.from({ length: 50 }, (_, i) => lap(s, i % 2 ? s.r1.id : s.r2.id, T0 + i * 100));
    const [a, b] = await Promise.all([tk('POST', s.url, { events }), tk('POST', s.url, { events })]);
    for (const res of [a, b]) {
      expect(res.statusCode).toBe(200);
      expect([...res.json().accepted].sort()).toEqual(events.map((e) => e.id).sort());
      expect(res.json().rejected).toEqual([]);
    }
    expect(await db.timingEvent.count()).toBe(50);
  });

  it('limite de 120/min é por sessão: esgotar uma não trava outra sessão do mesmo IP', async () => {
    const s = await setup();
    const other = await actingAs(app, db, 'TIMEKEEPER');
    // Corpo vazio responde 400 rápido, mas conta na cota.
    for (let i = 0; i < 120; i++) await tk('POST', s.url, {});
    expect((await tk('POST', s.url, {})).statusCode).toBe(429);
    expect((await other('POST', s.url, {})).statusCode).toBe(400);
  });

  it('lote inválido: 400 (envelope, 0 ou 201 eventos, item sem id uuid)', async () => {
    const s = await setup();
    expect((await tk('POST', s.url, {})).statusCode).toBe(400);
    expect((await tk('POST', s.url, { events: [] })).statusCode).toBe(400);
    const many = Array.from({ length: 201 }, (_, i) => lap(s, s.r1.id, T0 + i));
    expect((await tk('POST', s.url, { events: many })).statusCode).toBe(400);
    expect((await tk('POST', s.url, { events: [{ ...lap(s, s.r1.id, T0), id: 'nao-e-uuid' }] })).statusCode).toBe(400);
    expect((await tk('POST', s.url, { events: [lap(s, s.r1.id, T0), 'lixo'] })).statusCode).toBe(400);
    expect(await db.timingEvent.count()).toBe(0);
  });

  it('fora da lista: nº que corre na bateria preenche registrationId', async () => {
    const s = await setup();
    const e = lap(s, null, T0 + 1000, { payload: { raceNumber: '27' } });
    expect((await tk('POST', s.url, { events: [e] })).json().accepted).toEqual([e.id]);
    const row = await db.timingEvent.findUniqueOrThrow({ where: { id: e.id } });
    expect(row.registrationId).toBe(s.r2.id);
  });

  it('fora da lista: nº que só existe em categoria que não corre a bateria fica nulo (e é aceito)', async () => {
    const s = await setup();
    const e = lap(s, null, T0 + 1000, { payload: { raceNumber: '99' } });
    expect((await tk('POST', s.url, { events: [e] })).json().accepted).toEqual([e.id]);
    expect((await db.timingEvent.findUniqueOrThrow({ where: { id: e.id } })).registrationId).toBeNull();
  });

  it('fora da lista: inscrição não confirmada ou nº desconhecido ficam nulos; nº em 2 categorias da bateria fica nulo', async () => {
    const s = await setup();
    await register(s.ev.id, s.mx2.id, '55', 'CANCELED');
    const heat2 = (await org('POST', `/api/events/${s.ev.id}/heats`, { name: 'Bateria 2', eventCategoryIds: [s.mx2.id, s.mx1.id] })).json();
    await register(s.ev.id, s.mx1.id, '14');
    const cancel = lap(s, null, T0 + 1000, { payload: { raceNumber: '55' } });
    const unknown = lap(s, null, T0 + 2000, { payload: { raceNumber: '77' } });
    await tk('POST', s.url, { events: [cancel, unknown] });
    const dup = lap({ heat: heat2 }, null, T0 + 3000, { payload: { raceNumber: '14' } });
    await tk('POST', `/api/timekeeping/heats/${heat2.id}/events`, { events: [dup] });
    for (const e of [cancel, unknown, dup]) {
      expect((await db.timingEvent.findUniqueOrThrow({ where: { id: e.id } })).registrationId).toBeNull();
    }
  });

  it('fora da lista: "5" acha o "05" e "07" acha o "7"; "5" nunca acha o "50"', async () => {
    const s = await setup();
    const r05 = await register(s.ev.id, s.mx2.id, '05');
    const r7 = await register(s.ev.id, s.mx2.id, '7');
    await register(s.ev.id, s.mx2.id, '50');
    const five = lap(s, null, T0 + 1000, { payload: { raceNumber: '5' } });
    const seven = lap(s, null, T0 + 2000, { payload: { raceNumber: '07' } });
    await tk('POST', s.url, { events: [five, seven] });
    expect((await db.timingEvent.findUniqueOrThrow({ where: { id: five.id } })).registrationId).toBe(r05.id);
    expect((await db.timingEvent.findUniqueOrThrow({ where: { id: seven.id } })).registrationId).toBe(r7.id);
  });

  it('fora da lista: com "5" e "05" inscritos, o nº exato vence', async () => {
    const s = await setup();
    const r5 = await register(s.ev.id, s.mx2.id, '5');
    await register(s.ev.id, s.mx2.id, '05');
    const e = lap(s, null, T0 + 1000, { payload: { raceNumber: '5' } });
    await tk('POST', s.url, { events: [e] });
    expect((await db.timingEvent.findUniqueOrThrow({ where: { id: e.id } })).registrationId).toBe(r5.id);
  });

  it('HEAT_START e UNDO de HEAT_START sem inscrição são aceitos', async () => {
    const s = await setup();
    const start = lap(s, null, T0, { type: 'HEAT_START' });
    const undo = lap(s, null, T0 + 500, { type: 'UNDO', payload: { undoneEventId: start.id } });
    const res = await tk('POST', s.url, { events: [start, undo] });
    expect(res.json().accepted).toEqual([start.id, undo.id]);
    expect(await db.timingEvent.count()).toBe(2);
  });

  it('bateria cancelada: grava e avisa HEAT_CANCELED; evento cancelado também', async () => {
    const s = await setup();
    await db.heat.update({ where: { id: s.heat.id }, data: { status: 'CANCELED' } });
    const e = lap(s, s.r1.id, T0 + 1000);
    const res = await tk('POST', s.url, { events: [e] });
    expect(res.json().accepted).toEqual([e.id]);
    expect(res.json().warnings).toEqual([{ code: 'HEAT_CANCELED', message: 'Bateria ou evento cancelado: os lançamentos foram guardados mesmo assim.' }]);
    expect(await db.timingEvent.count()).toBe(1);

    await db.heat.update({ where: { id: s.heat.id }, data: { status: 'SCHEDULED' } });
    await db.event.update({ where: { id: s.ev.id }, data: { status: 'CANCELED' } });
    const res2 = await tk('POST', s.url, { events: [lap(s, s.r1.id, T0 + 2000)] });
    expect(res2.json().warnings.map((w: { code: string }) => w.code)).toEqual(['HEAT_CANCELED']);
  });

  it('bateria inexistente: 404 HEAT_NOT_FOUND', async () => {
    const s = await setup();
    const res = await tk('POST', '/api/timekeeping/heats/019a0000-0000-7000-8000-000000000000/events', { events: [lap(s, s.r1.id, T0)] });
    expect(res.statusCode).toBe(404);
    expect(res.json().code).toBe('HEAT_NOT_FOUND');
  });

  it('PILOT e SECRETARY recebem 403; ORGANIZER pode (com o próprio createdById)', async () => {
    const s = await setup();
    for (const role of ['PILOT', 'SECRETARY'] as const) {
      const who = await actingAs(app, db, role);
      expect((await who('POST', s.url, { events: [lap(s, s.r1.id, T0)] })).statusCode).toBe(403);
    }
    const orgId = (await db.user.findFirstOrThrow({ where: { role: 'ORGANIZER' } })).id;
    const res = await org('POST', s.url, { events: [lap(s, s.r1.id, T0, { createdById: orgId })] });
    expect(res.json().accepted).toHaveLength(1);
  });

  it('sem login: 401', async () => {
    const s = await setup();
    const res = await app.inject({ method: 'POST', url: s.url, payload: { events: [lap(s, s.r1.id, T0)] } });
    expect(res.statusCode).toBe(401);
  });
});

describe('GET /api/timekeeping/heats/:heatId/events?since=', () => {
  const ids = (res: { json: () => { events: { id: string }[] } }) => res.json().events.map((e) => e.id);

  it('sem cursor traz tudo em ordem; com o nextCursor traz só os novos', async () => {
    const s = await setup();
    const a = [lap(s, s.r1.id, T0 + 1000), lap(s, s.r2.id, T0 + 2000)];
    await tk('POST', s.url, { events: a });
    const first = await tk('GET', s.url);
    expect(first.statusCode).toBe(200);
    expect(ids(first)).toEqual([...a.map((e) => e.id)].sort());
    expect(first.json().serverNow).toBe(now.getTime());
    expect(first.json().events[0].serverReceivedAt).toBe(now.getTime());
    expect(first.json().nextCursor).toEqual(expect.any(String));

    now = new Date(now.getTime() + 5000);
    const b = [lap(s, s.r1.id, T0 + 3000)];
    await tk('POST', s.url, { events: b });
    const next = await tk('GET', `${s.url}?since=${first.json().nextCursor}`);
    expect(ids(next)).toEqual([b[0]!.id]);
    // Nada novo: página vazia e sem cursor (o cliente mantém o que tem).
    const empty = await tk('GET', `${s.url}?since=${next.json().nextCursor}`);
    expect(empty.json().events).toEqual([]);
    expect(empty.json().nextCursor).toBeNull();
  });

  it('501 eventos no mesmo ms: nenhum se perde na virada de página', async () => {
    const s = await setup();
    const at = new Date(now);
    await db.timingEvent.createMany({
      data: Array.from({ length: 501 }, () => ({
        id: uuid(), heatId: s.heat.id, registrationId: s.r1.id, type: 'LAP_PASS' as const, deviceTimestamp: new Date(T0),
        serverReceivedAt: at, source: 'MANUAL' as const, deviceId: 'tablet-1', createdById: tkId, payload: {},
      })),
    });
    const p1 = (await tk('GET', s.url)).json();
    expect(p1.events).toHaveLength(500);
    const p2 = (await tk('GET', `${s.url}?since=${p1.nextCursor}`)).json();
    expect(p2.events).toHaveLength(1);
    const all = [...p1.events, ...p2.events].map((e: { id: string }) => e.id);
    expect(new Set(all).size).toBe(501);
    expect(all).toEqual([...all].sort());
  });

  it('lote que esperou na trava (relógio mais antigo) não fica atrás do cursor do leitor', async () => {
    const s = await setup();
    await tk('POST', s.url, { events: [lap(s, s.r1.id, T0 + 1000)] }); // lote A, relógio T
    const cursor = (await tk('GET', s.url)).json().nextCursor;
    now = new Date(now.getTime() - 30_000); // lote B com relógio anterior ao de A
    const b = lap(s, s.r2.id, T0 + 2000);
    const res = await tk('POST', s.url, { events: [b] });
    expect(res.json().serverNow).toBe(now.getTime()); // serverNow continua sendo o relógio
    const next = await tk('GET', `${s.url}?since=${cursor}`);
    expect(ids(next)).toEqual([b.id]);
  });

  it('cursor inválido: 400 INVALID_CURSOR', async () => {
    const s = await setup();
    const b64 = (t: string) => Buffer.from(t).toString('base64url');
    const good = '019a8f00-0000-7000-8000-000000000001';
    for (const bad of ['lixo!!', b64('abc'), b64(`12.5|${good}`), b64(`123|nao-uuid`), b64(`123|${good}|x`), b64(`-5|${good}`)]) {
      const res = await tk('GET', `${s.url}?since=${bad}`);
      expect(res.statusCode, bad).toBe(400);
      expect(res.json().code).toBe('INVALID_CURSOR');
    }
  });

  it('bateria inexistente: 404; PILOT 403; sem login 401', async () => {
    const s = await setup();
    expect((await tk('GET', '/api/timekeeping/heats/019a0000-0000-7000-8000-000000000000/events')).json().code).toBe('HEAT_NOT_FOUND');
    expect((await (await actingAs(app, db, 'PILOT'))('GET', s.url)).statusCode).toBe(403);
    expect((await app.inject({ method: 'GET', url: s.url })).statusCode).toBe(401);
  });
});

describe('LINK (vínculo de passagem fora da lista)', () => {
  const linkOf = (s: Awaited<ReturnType<typeof setup>>, target: string) =>
    lap(s, s.r1.id, T0 + 5000, { type: 'LINK', deviceId: 'painel', payload: { linkedEventIds: [target], reason: 'Era o 14' } });

  it('pela rota de pista é rejeitado como INVALID e nada é gravado', async () => {
    const s = await setup();
    const off = lap(s, null, T0 + 1000, { payload: { raceNumber: '88' } });
    await tk('POST', s.url, { events: [off] });
    const link = linkOf(s, off.id);
    const res = await tk('POST', s.url, { events: [link] });
    expect(res.statusCode).toBe(200);
    expect(res.json().rejected).toEqual([{ id: link.id, code: 'INVALID' }]);
    expect(res.json().accepted).toEqual([]);
    expect(await db.timingEvent.count({ where: { type: 'LINK' } })).toBe(0);
  });

  it('com origin PANEL o serviço aceita e grava o LINK', async () => {
    const s = await setup();
    const off = lap(s, null, T0 + 1000, { payload: { raceNumber: '88' } });
    await tk('POST', s.url, { events: [off] });
    const link = linkOf(s, off.id);
    const res = await ingestTimingBatch(db, s.heat.id, tkId, { events: [link] }, () => now, 'PANEL');
    expect(res.rejected).toEqual([]);
    expect(res.accepted).toEqual([link.id]);
    expect(await db.timingEvent.count({ where: { type: 'LINK' } })).toBe(1);
  });

  it('com origin PANEL, LINK que cita passagem de outra bateria é INVALID', async () => {
    const s = await setup();
    const other = (await org('POST', `/api/events/${s.ev.id}/heats`, { name: 'Bateria 2', eventCategoryIds: [s.mx2.id] })).json();
    const off = lap({ heat: other }, null, T0 + 1000, { payload: { raceNumber: '88' } });
    await tk('POST', `/api/timekeeping/heats/${other.id}/events`, { events: [off] });
    const link = linkOf(s, off.id);
    const res = await ingestTimingBatch(db, s.heat.id, tkId, { events: [link] }, () => now, 'PANEL');
    expect(res.rejected).toEqual([{ id: link.id, code: 'INVALID' }]);
  });
});
