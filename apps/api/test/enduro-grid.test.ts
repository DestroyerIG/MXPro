import type { PrismaClient } from '@mxpro/db';
import { ENDURO_TEMPLATE } from '@mxpro/rules-engine';
import type { EnduroStartGridDto } from '@mxpro/shared';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { buildEnduroGridPdfDoc } from '../src/enduro/enduro-grid-pdf.ts';
import { zonedToUtcMs } from '../src/enduro/zoned-time.ts';
import { actingAs, integrationApp, resetDb, testDb } from './db-helpers.ts';

/** Grid de largada do Enduro (por categoria e dia): gerar, ver, bloquear e imprimir. Banco real. */

let db: PrismaClient;
let app: Awaited<ReturnType<typeof integrationApp>>;
let org: Awaited<ReturnType<typeof actingAs>>;
let sec: Awaited<ReturnType<typeof actingAs>>;
let tk: Awaited<ReturnType<typeof actingAs>>;
let pilot: Awaited<ReturnType<typeof actingAs>>;

const DAY = '2027-03-13';
const DAY2 = '2027-03-14';
const [ES1] = ENDURO_TEMPLATE.specials.map((s) => s.key) as [string];
const BODY = { method: 'RACE_NUMBER', firstStart: '08:00', intervalSeconds: 60, ridersPerSlot: 1 } as const;

beforeAll(() => {
  db = testDb();
});
afterAll(async () => {
  await db.$disconnect();
});
beforeEach(async () => {
  await app?.close();
  await resetDb(db);
  app = await integrationApp(db, {}, { now: () => new Date('2027-03-13T12:00:00Z') });
  org = await actingAs(app, db, 'ORGANIZER');
  sec = await actingAs(app, db, 'SECRETARY');
  tk = await actingAs(app, db, 'TIMEKEEPER');
  pilot = await actingAs(app, db, 'PILOT');
});

async function setup(modality: 'ENDURO' | 'MOTOCROSS' = 'ENDURO') {
  const event = (await org('POST', '/api/events', { name: 'Enduro da Serra', startDate: DAY, endDate: DAY2, venue: 'Trilha', city: 'Lages', state: 'SC' })).json();
  const cat = (await org('POST', '/api/categories', { name: 'Enduro Pro' })).json();
  const ec = (await org('POST', `/api/events/${event.id}/categories`, { categoryId: cat.id, modality, entryFeeCents: 15000 })).json();
  if (modality === 'ENDURO') await org('PUT', `/api/events/${event.id}/categories/${ec.id}/rules`, { config: ENDURO_TEMPLATE });
  const reg = async (name: string, raceNumber: string) =>
    (await sec('POST', `/api/events/${event.id}/registrations/manual`, { pilot: { name }, eventCategoryId: ec.id, raceNumber, bike: 'KTM 300', paperConsent: true })).json().id as string;
  const url = (day = DAY) => `/api/events/${event.id}/enduro/${ec.id}/${day}/grid`;
  const generate = (body: object = BODY, day = DAY, who = sec) => who('POST', url(day), body);
  return { event, ec, reg, url, generate };
}

describe('gerar e ver', () => {
  it('antes de gerar: grid vazio, confirmados e pode gerar', async () => {
    const { reg, url } = await setup();
    await reg('Ana', '1');
    const g = (await sec('GET', url())).json() as EnduroStartGridDto;
    expect(g).toMatchObject({ generated: null, positions: [], stale: false, confirmedCount: 1, canGenerate: true, lockedReason: null, days: [DAY, DAY2], categoryName: 'Enduro Pro' });
    expect(g.missing).toHaveLength(1);
  });

  it('nº de largada, 60 s: posições, horários no fuso do evento (08:00 BRT = 11:00Z) e audit log', async () => {
    const { reg, generate } = await setup();
    const a = await reg('Ana', '12');
    const b = await reg('Bruno', '2');
    const res = await generate();
    expect(res.statusCode).toBe(200);
    const g = res.json() as EnduroStartGridDto;
    expect(g.timeZone).toBe('America/Sao_Paulo');
    expect(g.positions.map((p) => p.registrationId)).toEqual([b, a]);
    expect(g.positions.map((p) => p.startAt)).toEqual(['2027-03-13T11:00:00.000Z', '2027-03-13T11:01:00.000Z']);
    expect(g.generated).toMatchObject({ method: 'RACE_NUMBER', seed: null, firstStart: '08:00', intervalSeconds: 60, ridersPerSlot: 1 });
    expect(g).toMatchObject({ stale: false, missing: [] });
    const log = await db.auditLog.findFirstOrThrow({ where: { entityType: 'enduro_start_list' } });
    expect(log.action).toBe('enduro_grid.generate');
    expect(log.after).toMatchObject({ method: 'RACE_NUMBER', registrationIds: [b, a] });
  });

  it('vários pilotos por horário e sorteio com semente gravada (mesmo grid ao repetir)', async () => {
    const { reg, generate } = await setup();
    for (const n of ['1', '2', '3']) await reg(`P${n}`, n);
    const g = (await generate({ ...BODY, method: 'GRID_DRAW', ridersPerSlot: 2, intervalSeconds: 30 })).json() as EnduroStartGridDto;
    expect(g.positions.map((p) => p.startAt.slice(11, 19))).toEqual(['11:00:00', '11:00:00', '11:00:30']);
    expect(g.generated!.seed).toEqual(expect.any(Number));
  });

  it('ordem de inscrição', async () => {
    const { reg, generate } = await setup();
    const b = await reg('Bruno', '9');
    const a = await reg('Ana', '1');
    const g = (await generate({ ...BODY, method: 'GRID_REGISTRATION_ORDER' })).json() as EnduroStartGridDto;
    expect(g.positions.map((p) => p.registrationId)).toEqual([b, a]);
  });

  it('regerar substitui a lista; audit guarda o antes', async () => {
    const { reg, generate } = await setup();
    await reg('Ana', '1');
    await generate();
    const g = (await generate({ ...BODY, firstStart: '09:30' })).json() as EnduroStartGridDto;
    expect(g.generated!.firstStart).toBe('09:30');
    expect(g.positions).toHaveLength(1);
    expect(await db.enduroStartList.count()).toBe(1);
    const logs = await db.auditLog.findMany({ where: { entityType: 'enduro_start_list' }, orderBy: { createdAt: 'asc' } });
    expect(logs).toHaveLength(2);
    expect(logs[1]!.before).toMatchObject({ method: 'RACE_NUMBER' });
  });

  it('confirmado depois: aparece em "fora do grid" e o grid fica desatualizado; inscrição que saiu fica inativa', async () => {
    const { ec, reg, generate, url } = await setup();
    const a = await reg('Ana', '1');
    const b = await reg('Bruno', '2');
    await generate();
    const c = await reg('Carla', '3');
    await db.registration.update({ where: { id: b }, data: { status: 'CANCELED' } });
    const g = (await sec('GET', url())).json() as EnduroStartGridDto;
    expect(g.stale).toBe(true);
    expect(g.missing.map((m) => m.registrationId)).toEqual([c]);
    expect(g.positions.map((p) => [p.registrationId, p.active])).toEqual([[a, true], [b, false]]);
    expect(g.confirmedCount).toBe(2);
    expect(ec.id).toBeTruthy();
  });
});

describe('erros e permissões', () => {
  it('TIMEKEEPER e PILOT: 403; sem login: 401', async () => {
    const { reg, generate, url } = await setup();
    await reg('Ana', '1');
    expect((await generate(BODY, DAY, tk)).statusCode).toBe(403);
    expect((await pilot('GET', url())).statusCode).toBe(403);
    expect((await app.inject({ method: 'GET', url: url() })).statusCode).toBe(401);
    expect((await generate(BODY, DAY, org)).statusCode).toBe(200);
  });

  it('categoria não Enduro, dia fora do evento, sem inscritos e corpo inválido', async () => {
    const mx = await setup('MOTOCROSS');
    expect((await mx.generate()).json().code).toBe('NOT_ENDURO');
    await resetDb(db);
    org = await actingAs(app, db, 'ORGANIZER');
    sec = await actingAs(app, db, 'SECRETARY');
    const s = await setup();
    expect((await s.generate(BODY, '2027-03-20')).json().code).toBe('ENDURO_DAY_NOT_FOUND');
    const empty = await s.generate();
    expect(empty.statusCode).toBe(409);
    expect(empty.json()).toMatchObject({ code: 'ENDURO_GRID_EMPTY', message: 'Não há inscritos confirmados nesta categoria.' });
    await s.reg('Ana', '1');
    expect((await s.generate({ ...BODY, intervalSeconds: 45 })).statusCode).toBe(400);
    expect((await s.generate({ ...BODY, firstStart: '8h' })).statusCode).toBe(400);
    expect((await s.generate({ ...BODY, ridersPerSlot: 11 })).statusCode).toBe(400);
    expect((await s.generate({ ...BODY, method: 'X' })).statusCode).toBe(400);
  });
});

describe('bloqueio', () => {
  const LOCKED = 'Já há passagens de CH lançadas neste dia; o grid não pode mais ser gerado de novo.';
  const CH1 = 'ch_aaaaaaa1';
  async function withCh() {
    const s = await setup();
    const config = { ...ENDURO_TEMPLATE, controls: [{ key: CH1, name: 'CH1', idealOffsetMinutes: 60 }] };
    expect((await org('PUT', `/api/events/${s.event.id}/categories/${s.ec.id}/rules`, { config })).statusCode).toBe(200);
    const times = (body: object, day = DAY) => sec('POST', `/api/events/${s.event.id}/enduro/${s.ec.id}/${day}/times`, body);
    return { ...s, times };
  }

  it('tempo de especial não bloqueia (nem sem grid gerado)', async () => {
    const { reg, generate, url, times } = await withCh();
    const a = await reg('Ana', '1');
    expect((await times({ times: [{ registrationId: a, specialKey: ES1, timeMs: 60_000 }] })).statusCode).toBe(200);
    expect(((await sec('GET', url())).json() as EnduroStartGridDto)).toMatchObject({ canGenerate: true, lockedReason: null });
    expect((await generate()).statusCode).toBe(200);
    expect((await generate()).statusCode).toBe(200);
  });

  it('passagem de CH no dia bloqueia; passagem de outro dia não; apagar a passagem destrava', async () => {
    const { reg, generate, url, times } = await withCh();
    const a = await reg('Ana', '1');
    await generate();
    await generate(BODY, DAY2);
    expect((await times({ times: [{ registrationId: a, specialKey: CH1, timeMs: 9 * 3_600_000 }] }, DAY2)).statusCode).toBe(200);
    expect((await generate()).statusCode).toBe(200);

    expect((await times({ times: [{ registrationId: a, specialKey: CH1, timeMs: 9 * 3_600_000 }] })).statusCode).toBe(200);
    const res = await generate();
    expect(res.statusCode).toBe(409);
    expect(res.json()).toMatchObject({ code: 'ENDURO_GRID_LOCKED', message: LOCKED });
    expect((await sec('GET', url())).json() as EnduroStartGridDto).toMatchObject({ canGenerate: false, lockedReason: LOCKED });

    expect((await times({ times: [{ registrationId: a, specialKey: CH1, timeMs: null, reason: 'Lançado no piloto errado' }] })).statusCode).toBe(200);
    expect((await sec('GET', url())).json() as EnduroStartGridDto).toMatchObject({ canGenerate: true, lockedReason: null });
    expect((await generate()).statusCode).toBe(200);
  });

  it('dia oficializado bloqueia', async () => {
    const { event, ec, reg, generate } = await setup();
    const a = await reg('Ana', '1');
    for (const s of ENDURO_TEMPLATE.specials) await sec('POST', `/api/events/${event.id}/enduro/${ec.id}/${DAY}/times`, { times: [{ registrationId: a, specialKey: s.key, timeMs: 60_000 }] });
    expect((await org('POST', `/api/events/${event.id}/results/${ec.id}/${DAY}/officialize`)).statusCode).toBe(201);
    expect((await generate()).json()).toMatchObject({ code: 'ENDURO_GRID_LOCKED', message: 'Este dia já foi oficializado; o grid não pode mais ser alterado.' });
  });

  it('evento encerrado: 409 EVENT_LOCKED', async () => {
    const { event, reg, generate } = await setup();
    await reg('Ana', '1');
    await db.event.update({ where: { id: event.id }, data: { status: 'FINISHED' } });
    expect((await generate()).json().code).toBe('EVENT_LOCKED');
  });
});

describe('incluir no fim do grid (piloto atrasado)', () => {
  const CH1 = 'ch_aaaaaaa1';
  const append = (s: Awaited<ReturnType<typeof setup>>, registrationId: string, who = sec) => who('POST', `${s.url()}/append`, { registrationId });

  it('entra na última posição; o horário segue intervalo e pilotos por horário; audit; stale some quando todos entram', async () => {
    const s = await setup();
    const a = await s.reg('Ana', '1');
    const b = await s.reg('Bruno', '2');
    const gen = (await s.generate({ ...BODY, intervalSeconds: 30, ridersPerSlot: 2 })).json() as EnduroStartGridDto;
    // 08:00 BRT = 11:00Z; 2 por horário: as posições 1 e 2 largam juntas, a 3 é a próxima.
    expect(gen).toMatchObject({ canAppend: true, nextStartAt: '2027-03-13T11:00:30.000Z' });
    const c = await s.reg('Carla', '3');
    const d = await s.reg('Davi', '4');
    const e = await s.reg('Eva', '5');

    const r1 = await append(s, c);
    expect(r1.statusCode).toBe(200);
    const g1 = r1.json() as EnduroStartGridDto;
    expect(g1.positions.map((p) => [p.position, p.registrationId, p.startAt.slice(11, 19)])).toEqual([
      [1, a, '11:00:00'],
      [2, b, '11:00:00'],
      [3, c, '11:00:30'],
    ]);
    expect(g1).toMatchObject({ stale: true, nextStartAt: '2027-03-13T11:00:30.000Z' });
    expect(g1.missing.map((m) => m.registrationId).sort()).toEqual([d, e].sort());

    await append(s, d, org);
    const g3 = (await append(s, e)).json() as EnduroStartGridDto;
    expect(g3.positions.slice(3).map((p) => [p.position, p.registrationId, p.startAt.slice(11, 19)])).toEqual([
      [4, d, '11:00:30'],
      [5, e, '11:01:00'],
    ]);
    expect(g3).toMatchObject({ stale: false, missing: [], confirmedCount: 5 });
    // Incluir não muda os parâmetros da geração.
    expect(g3.generated).toMatchObject({ firstStart: '08:00', intervalSeconds: 30, ridersPerSlot: 2 });

    const logs = await db.auditLog.findMany({ where: { action: 'enduro_grid.append' }, orderBy: { createdAt: 'asc' } });
    expect(logs).toHaveLength(3);
    expect(logs[0]).toMatchObject({ entityType: 'enduro_start_list' });
    expect(logs[0]!.after).toMatchObject({ registrationId: c, position: 3, startAt: '2027-03-13T11:00:30.000Z' });
  });

  it('funciona com passagem de CH lançada (que trava o gerar de novo)', async () => {
    const s = await setup();
    const config = { ...ENDURO_TEMPLATE, controls: [{ key: CH1, name: 'CH1', idealOffsetMinutes: 60 }] };
    expect((await org('PUT', `/api/events/${s.event.id}/categories/${s.ec.id}/rules`, { config })).statusCode).toBe(200);
    const a = await s.reg('Ana', '1');
    await s.generate();
    const times = (body: object) => sec('POST', `/api/events/${s.event.id}/enduro/${s.ec.id}/${DAY}/times`, body);
    expect((await times({ times: [{ registrationId: a, specialKey: CH1, timeMs: 9 * 3_600_000 }] })).statusCode).toBe(200);
    const late = await s.reg('Lucas', '88');
    const before = (await sec('GET', s.url())).json() as EnduroStartGridDto;
    expect(before).toMatchObject({ canGenerate: false, canAppend: true, stale: true, nextStartAt: '2027-03-13T11:01:00.000Z' });

    const res = await append(s, late);
    expect(res.statusCode).toBe(200);
    expect((res.json() as EnduroStartGridDto).positions.at(-1)).toMatchObject({ position: 2, registrationId: late, startAt: '2027-03-13T11:01:00.000Z' });
    // Com o piloto no grid, a passagem de CH dele passa a ser aceita.
    expect((await times({ times: [{ registrationId: late, specialKey: CH1, timeMs: 9 * 3_600_000 + 60_000 }] })).statusCode).toBe(200);
  });

  it('409: grid não gerado, piloto já no grid, inscrição não confirmada ou de outra categoria', async () => {
    const s = await setup();
    const a = await s.reg('Ana', '1');
    const notGenerated = await append(s, a);
    expect(notGenerated.statusCode).toBe(409);
    expect(notGenerated.json()).toMatchObject({ code: 'ENDURO_GRID_NOT_GENERATED', message: 'Gere o grid antes de incluir pilotos.' });
    expect((await sec('GET', s.url())).json() as EnduroStartGridDto).toMatchObject({ canAppend: false, nextStartAt: null });

    await s.generate();
    const again = await append(s, a);
    expect(again.statusCode).toBe(409);
    expect(again.json()).toMatchObject({ code: 'ALREADY_IN_GRID', message: 'Este piloto já está no grid.' });

    const canceled = await s.reg('Bruno', '2');
    await db.registration.update({ where: { id: canceled }, data: { status: 'CANCELED' } });
    const notConfirmed = { code: 'REGISTRATION_NOT_CONFIRMED', message: 'Só piloto com inscrição confirmada entra no grid.' };
    expect((await append(s, canceled)).json()).toMatchObject(notConfirmed);

    const cat2 = (await org('POST', '/api/categories', { name: 'Enduro Master' })).json();
    const ec2 = (await org('POST', `/api/events/${s.event.id}/categories`, { categoryId: cat2.id, modality: 'ENDURO', entryFeeCents: 15000 })).json();
    const other = (
      await sec('POST', `/api/events/${s.event.id}/registrations/manual`, { pilot: { name: 'Caio' }, eventCategoryId: ec2.id, raceNumber: '7', bike: 'KTM 300', paperConsent: true })
    ).json().id as string;
    const res = await append(s, other);
    expect(res.statusCode).toBe(409);
    expect(res.json()).toMatchObject(notConfirmed);
    expect(await db.enduroStartPosition.count()).toBe(1);
  });

  it('409: dia oficializado e evento encerrado (mesmas mensagens do gerar)', async () => {
    const s = await setup();
    const a = await s.reg('Ana', '1');
    await s.generate();
    const late = await s.reg('Lucas', '88');
    for (const sp of ENDURO_TEMPLATE.specials) await sec('POST', `/api/events/${s.event.id}/enduro/${s.ec.id}/${DAY}/times`, { times: [{ registrationId: a, specialKey: sp.key, timeMs: 60_000 }] });
    expect((await org('POST', `/api/events/${s.event.id}/results/${s.ec.id}/${DAY}/officialize`)).statusCode).toBe(201);
    const official = await append(s, late);
    expect(official.statusCode).toBe(409);
    expect(official.json()).toMatchObject({ code: 'ENDURO_GRID_LOCKED', message: 'Este dia já foi oficializado; o grid não pode mais ser alterado.' });
    expect((await sec('GET', s.url())).json() as EnduroStartGridDto).toMatchObject({ canAppend: false });

    // Outro dia, evento encerrado.
    await s.generate(BODY, DAY2);
    await db.event.update({ where: { id: s.event.id }, data: { status: 'FINISHED' } });
    const finished = await sec('POST', `${s.url(DAY2)}/append`, { registrationId: late });
    expect(finished.json()).toMatchObject({ code: 'EVENT_LOCKED', message: 'Evento encerrado ou cancelado não pode ser alterado.' });
  });

  it('403 para cronometrista e piloto; 400 com corpo inválido', async () => {
    const s = await setup();
    await s.reg('Ana', '1');
    await s.generate();
    const late = await s.reg('Lucas', '88');
    expect((await append(s, late, tk)).statusCode).toBe(403);
    expect((await append(s, late, pilot)).statusCode).toBe(403);
    expect((await sec('POST', `${s.url()}/append`, { registrationId: 'x' })).statusCode).toBe(400);
    expect((await sec('POST', `${s.url()}/append`, {})).statusCode).toBe(400);
    expect(await db.auditLog.count({ where: { action: 'enduro_grid.append' } })).toBe(0);
  });

  it('dois "incluir" ao mesmo tempo ganham posições e horários distintos; o mesmo piloto duas vezes entra uma só', async () => {
    const s = await setup();
    await s.reg('Ana', '1');
    await s.generate();
    const c = await s.reg('Carla', '3');
    const d = await s.reg('Davi', '4');
    const [r1, r2] = await Promise.all([append(s, c), append(s, d, org)]);
    expect([r1.statusCode, r2.statusCode]).toEqual([200, 200]);
    const rows = await db.enduroStartPosition.findMany({ orderBy: { position: 'asc' } });
    expect(rows.map((r) => r.position)).toEqual([1, 2, 3]);
    expect(rows.slice(1).map((r) => r.registrationId).sort()).toEqual([c, d].sort());
    expect(rows.map((r) => r.startAt.toISOString().slice(11, 19))).toEqual(['11:00:00', '11:01:00', '11:02:00']);

    const e = await s.reg('Eva', '5');
    const twice = await Promise.all([append(s, e), append(s, e)]);
    expect(twice.map((r) => r.statusCode).sort()).toEqual([200, 409]);
    expect(twice.find((r) => r.statusCode === 409)!.json().code).toBe('ALREADY_IN_GRID');
    expect(await db.enduroStartPosition.count()).toBe(4);
  });
});

describe('PDF e mensagem da bateria', () => {
  it('PDF: 404 antes de gerar, 200 depois, com o horário no fuso do evento', async () => {
    const { reg, generate, url } = await setup();
    await reg('Ana', '1');
    const none = await sec('GET', `${url()}.pdf`);
    expect(none.statusCode).toBe(404);
    expect(none.json().code).toBe('ENDURO_GRID_NOT_GENERATED');
    const g = (await generate()).json() as EnduroStartGridDto;
    const res = await sec('GET', `${url()}.pdf`);
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toBe('application/pdf');
    expect(res.rawPayload.subarray(0, 4).toString()).toBe('%PDF');
    const doc = JSON.stringify(buildEnduroGridPdfDoc(g, { brandName: 'MXPro', primaryColor: '#111111', logo: null, nameMode: 'FULL_NAME' }));
    expect(doc).toContain('Grid de largada — Enduro Pro — 13/03/2027');
    expect(doc).toContain('08:00:00');
  });

  it('grid da bateria com categoria Enduro explica onde gerar', async () => {
    const { event, ec } = await setup();
    const heat = (await org('POST', `/api/events/${event.id}/heats`, { name: 'B', eventCategoryIds: [ec.id] })).json();
    const res = await org('POST', `/api/events/${event.id}/heats/${heat.id}/grid`, {});
    expect(res.statusCode).toBe(409);
    expect(res.json().message).toBe('Enduro não usa bateria: gere o grid na página da categoria (Eventos › categorias › Grid de largada).');
  });
});

describe('zonedToUtcMs', () => {
  it('08:00 em São Paulo = 11:00Z; fuso UTC = igual', () => {
    expect(new Date(zonedToUtcMs('2027-03-13', '08:00', 'America/Sao_Paulo')).toISOString()).toBe('2027-03-13T11:00:00.000Z');
    expect(new Date(zonedToUtcMs('2027-03-13', '08:00', 'UTC')).toISOString()).toBe('2027-03-13T08:00:00.000Z');
  });
});
