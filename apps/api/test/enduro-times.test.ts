import type { PrismaClient } from '@mxpro/db';
import { DEFAULT_CH_PENALTY, ENDURO_TEMPLATE } from '@mxpro/rules-engine';
import { type CategoryDaySummaryDto, type EnduroGridDto, START_KEY } from '@mxpro/shared';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { actingAs, integrationApp, resetDb, testDb } from './db-helpers.ts';

/** Grade de tempos do Enduro: gravação append-only, correção com motivo, resultado do dia derivado. Banco real. */

let db: PrismaClient;
let app: Awaited<ReturnType<typeof integrationApp>>;
let org: Awaited<ReturnType<typeof actingAs>>;
let sec: Awaited<ReturnType<typeof actingAs>>;

const DAY = '2027-03-13';
const DAY2 = '2027-03-14';
const [ES1, ES2, ES3] = ENDURO_TEMPLATE.specials.map((s) => s.key) as [string, string, string];
const MOTIVO = 'Cronometrista digitou errado';
const CH1 = 'ch_aaaaaaa1';
const CH2 = 'ch_bbbbbbb2';
/** Dois CH (1 h e 2 h depois da largada): atraso 30 s/min, adiantamento 1 min/min, 1 min de tolerância, máximo 30 min. */
const CONFIG_CH = {
  ...ENDURO_TEMPLATE,
  controls: [
    { key: CH1, name: 'CH1', idealOffsetMinutes: 60 },
    { key: CH2, name: 'CH2', idealOffsetMinutes: 120 },
  ],
  chPenalty: { latePerMinuteMs: 30_000, earlyPerMinuteMs: 60_000, toleranceMinutes: 1, maxLateMinutes: 30 },
};
/** Minuto do dia (horário local do evento) como `timeMs` de CH. */
const hm = (h: number, m: number) => (h * 60 + m) * 60_000;

beforeAll(() => {
  db = testDb();
});
afterAll(async () => {
  await db.$disconnect();
});
beforeEach(async () => {
  await app?.close();
  await resetDb(db);
  app = await integrationApp(db, {}, { now: () => new Date('2027-03-13T18:00:00Z') });
  org = await actingAs(app, db, 'ORGANIZER');
  sec = await actingAs(app, db, 'SECRETARY');
});

async function setup(opts: { modality?: 'ENDURO' | 'MOTOCROSS'; rules?: boolean; config?: object } = {}) {
  const event = (await org('POST', '/api/events', { name: 'Enduro da Serra', startDate: DAY, endDate: DAY2, venue: 'Trilha', city: 'Lages', state: 'SC' })).json();
  const cat = (await org('POST', '/api/categories', { name: 'Enduro Pro' })).json();
  const ec = (await org('POST', `/api/events/${event.id}/categories`, { categoryId: cat.id, modality: opts.modality ?? 'ENDURO', entryFeeCents: 15000 })).json();
  if (opts.rules !== false) await org('PUT', `/api/events/${event.id}/categories/${ec.id}/rules`, { config: opts.config ?? ENDURO_TEMPLATE });
  const reg = async (name: string, raceNumber: string, ecId = ec.id) =>
    (
      await sec('POST', `/api/events/${event.id}/registrations/manual`, {
        pilot: { name },
        eventCategoryId: ecId,
        raceNumber,
        bike: 'KTM 300',
        paperConsent: true,
      })
    ).json().id as string;
  const url = (day = DAY, id = ec.id) => `/api/events/${event.id}/enduro/${id}/${day}`;
  const post = (body: object, day = DAY, who = sec) => who('POST', `${url(day)}/times`, body);
  const grid = async (day = DAY) => (await sec('GET', url(day))).json() as EnduroGridDto;
  /** Grid de largada por nº, a cada 30 s a partir das 08:00 (horário do evento). */
  const startGrid = async (day = DAY) =>
    expect((await sec('POST', `${url(day)}/grid`, { method: 'RACE_NUMBER', firstStart: '08:00', intervalSeconds: 30, ridersPerSlot: 1 })).statusCode).toBe(200);
  return { event, ec, reg, url, post, grid, startGrid };
}
const t = (registrationId: string, specialKey: string, timeMs: number | null, reason?: string) => ({ registrationId, specialKey, timeMs, ...(reason ? { reason } : {}) });

describe('grade sem tempos', () => {
  it('lista confirmadas por nº, com as especiais, estado PENDING e os dias do evento', async () => {
    const { reg, grid } = await setup();
    const b = await reg('Bruno', '9');
    const a = await reg('Ana', '12');
    const c = await reg('Carla', '5');
    await db.registration.update({ where: { id: c }, data: { status: 'EXPIRED' } });
    const g = await grid();
    expect(g.rows.map((r) => r.registrationId)).toEqual([b, a]);
    expect(g.specials.map((s) => s.name)).toEqual(['ES1', 'ES2', 'ES3']);
    expect(g).toMatchObject({ state: 'PENDING', days: [DAY, DAY2], frozen: false, officialResultId: null, categoryName: 'Enduro Pro' });
    expect(g.rows[0]!.result).toMatchObject({ position: null, status: 'INCOMPLETE' });
  });
});

describe('gravar', () => {
  it('lote novo: 200, tempos na grade, resultado calculado e estado READY', async () => {
    const { reg, post, grid } = await setup();
    const a = await reg('Ana', '1');
    const b = await reg('Bruno', '2');
    const res = await post({ times: [t(a, ES1, 60_000), t(a, ES2, 61_000), t(a, ES3, 62_000), t(b, ES1, 60_000), t(b, ES2, 70_000), t(b, ES3, 62_000)] });
    expect(res.statusCode).toBe(200);
    const g = res.json() as EnduroGridDto;
    expect(g.state).toBe('READY');
    expect(g.frozen).toBe(true);
    expect(g.rows[0]!.times).toEqual({ [ES1]: 60_000, [ES2]: 61_000, [ES3]: 62_000 });
    expect(g.rows[0]!.result).toMatchObject({ position: 1, totalMs: 183_000, gapMs: null, status: 'FINISHED', points: 25 });
    expect(g.rows[1]!.result).toMatchObject({ position: 2, totalMs: 192_000, gapMs: 9_000 });
    expect(await grid()).toEqual(g);
  });

  it('regravar o mesmo valor não cria registro', async () => {
    const { reg, post } = await setup();
    const a = await reg('Ana', '1');
    await post({ times: [t(a, ES1, 60_000)] });
    const res = await post({ times: [t(a, ES1, 60_000)] });
    expect(res.statusCode).toBe(200);
    expect(await db.enduroStageTime.count()).toBe(1);
  });

  it('trocar um valor exige motivo; com motivo cria registro novo, audita e guarda os dois', async () => {
    const { reg, post } = await setup();
    const a = await reg('Ana', '1');
    await post({ times: [t(a, ES1, 60_000)] });
    const semMotivo = await post({ times: [t(a, ES1, 59_000)] });
    expect(semMotivo.statusCode).toBe(400);
    expect(semMotivo.json().details).toEqual([{ field: 'times.0.reason', message: 'Informe o motivo para corrigir um tempo já digitado.' }]);
    expect(await db.enduroStageTime.count()).toBe(1);

    const res = await post({ times: [t(a, ES1, 59_000, MOTIVO)] });
    expect(res.statusCode).toBe(200);
    expect((res.json() as EnduroGridDto).rows[0]!.times[ES1]).toBe(59_000);
    const rows = await db.enduroStageTime.findMany({ orderBy: { createdAt: 'asc' } });
    expect(rows.map((r) => r.timeMs)).toEqual([60_000, 59_000]);
    const audits = await db.auditLog.findMany({ where: { action: 'time.correct' } });
    expect(audits).toHaveLength(1);
    expect(audits[0]).toMatchObject({ entityType: 'enduro_time', entityId: rows[1]!.id, reason: MOTIVO, before: { timeMs: 60_000 }, after: { timeMs: 59_000 } });
  });

  it('apagar (null) com motivo: o tempo some e o piloto vira INCOMPLETE', async () => {
    const { reg, post } = await setup();
    const a = await reg('Ana', '1');
    await post({ times: [t(a, ES1, 60_000), t(a, ES2, 61_000), t(a, ES3, 62_000)] });
    const sem = await post({ times: [t(a, ES2, null)] });
    expect(sem.statusCode).toBe(400);
    const res = await post({ times: [t(a, ES2, null, MOTIVO)] });
    const g = res.json() as EnduroGridDto;
    expect(g.rows[0]!.times).toEqual({ [ES1]: 60_000, [ES3]: 62_000 });
    expect(g.rows[0]!.result).toMatchObject({ status: 'INCOMPLETE', position: null });
    expect(await db.enduroStageTime.count()).toBe(4);
  });
});

describe('validações', () => {
  it('inscrição de outra categoria ou não confirmada', async () => {
    const { event, ec, reg, post } = await setup();
    const cat2 = (await org('POST', '/api/categories', { name: 'Enduro Master' })).json();
    const ec2 = (await org('POST', `/api/events/${event.id}/categories`, { categoryId: cat2.id, modality: 'ENDURO', entryFeeCents: 1000 })).json();
    const outra = await reg('Outro', '7', ec2.id);
    const res = await post({ times: [t(outra, ES1, 60_000)] });
    expect(res.statusCode).toBe(400);
    expect(res.json().details[0].field).toBe('times.0.registrationId');

    const a = await reg('Ana', '1');
    await db.registration.update({ where: { id: a }, data: { status: 'CANCELED' } });
    expect((await post({ times: [t(a, ES1, 60_000)] })).statusCode).toBe(400);
    expect(await db.enduroStageTime.count()).toBe(0);
    expect(ec.id).toBeTruthy();
  });

  it('especial fora da config e tempo fora de 1 s a 24 h', async () => {
    const { reg, post } = await setup();
    const a = await reg('Ana', '1');
    const key = await post({ times: [t(a, 'es_naoexiste', 60_000)] });
    expect(key.statusCode).toBe(400);
    expect(key.json().details[0].field).toBe('times.0.specialKey');
    for (const ms of [999, 86_400_001]) {
      const res = await post({ times: [t(a, ES1, ms)] });
      expect(res.statusCode).toBe(400);
      expect(res.json().details[0].field).toBe('times.0.timeMs');
    }
    expect(await db.enduroStageTime.count()).toBe(0);
  });

  it('dia fora do evento: 404', async () => {
    const { reg, post, url } = await setup();
    const a = await reg('Ana', '1');
    const day = await post({ times: [t(a, ES1, 60_000)] }, '2027-03-15');
    expect(day.statusCode).toBe(404);
    expect(day.json().code).toBe('ENDURO_DAY_NOT_FOUND');
    expect((await sec('GET', url('2027-03-12'))).statusCode).toBe(404);
  });

  it('categoria que não é Enduro: 409 NOT_ENDURO', async () => {
    const { reg, post } = await setup({ modality: 'MOTOCROSS' });
    const a = await reg('Ana', '1');
    const res = await post({ times: [t(a, ES1, 60_000)] });
    expect(res.statusCode).toBe(409);
    expect(res.json().code).toBe('NOT_ENDURO');
  });

  it('Enduro sem regras salvas: 409 RULES_NOT_SET', async () => {
    const { reg, post } = await setup({ rules: false });
    const a = await reg('Ana', '1');
    const res = await post({ times: [t(a, ES1, 60_000)] });
    expect(res.statusCode).toBe(409);
    expect(res.json().code).toBe('RULES_NOT_SET');
  });
});

describe('regras mudam depois de digitar', () => {
  it('especial removida e reordenada: os tempos seguem a chave e a removida some do total', async () => {
    const { event, ec, reg, post, grid } = await setup();
    const a = await reg('Ana', '1');
    await post({ times: [t(a, ES1, 60_000), t(a, ES2, 61_000), t(a, ES3, 62_000)] });
    const config = { ...ENDURO_TEMPLATE, specials: [ENDURO_TEMPLATE.specials[2]!, ENDURO_TEMPLATE.specials[0]!] };
    const semMotivo = await org('PUT', `/api/events/${event.id}/categories/${ec.id}/rules`, { config });
    expect(semMotivo.statusCode).toBe(400);
    const salvo = await org('PUT', `/api/events/${event.id}/categories/${ec.id}/rules`, { config, reason: 'Retirada a ES2 do percurso' });
    expect(salvo.statusCode).toBe(200);

    const g = await grid();
    expect(g.specials.map((s) => s.key)).toEqual([ES3, ES1]);
    expect(g.rows[0]!.result).toMatchObject({ totalMs: 122_000, status: 'FINISHED', position: 1 });
    expect(g.rows[0]!.times[ES2]).toBe(61_000); // o registro continua guardado, só não conta
  });
});

describe('concorrência na mesma célula', () => {
  it('o segundo sem motivo é recusado; com motivo vence e os dois registros ficam', async () => {
    const { reg, post, grid } = await setup();
    const a = await reg('Ana', '1');
    expect((await post({ times: [t(a, ES1, 60_000)] })).statusCode).toBe(200);
    expect((await post({ times: [t(a, ES1, 65_000)] })).statusCode).toBe(400);
    expect((await post({ times: [t(a, ES1, 65_000, MOTIVO)] })).statusCode).toBe(200);
    expect((await grid()).rows[0]!.times[ES1]).toBe(65_000);
    expect(await db.enduroStageTime.count()).toBe(2);
  });
});

describe('grade oficializada segue o snapshot', () => {
  it('nova versão das regras e inscrição cancelada depois de oficializar não mudam a grade', async () => {
    const { event, ec, reg, post, grid } = await setup();
    const a = await reg('Ana', '1');
    const b = await reg('Bruno', '2');
    await post({ times: [t(a, ES1, 60_000), t(a, ES2, 61_000), t(a, ES3, 62_000), t(b, ES1, 60_000), t(b, ES2, 70_000), t(b, ES3, 62_000)] });
    expect((await org('POST', `/api/events/${event.id}/results/${ec.id}/${DAY}/officialize`)).statusCode).toBe(201);
    const antes = await grid();
    expect(antes.state).toBe('OFFICIAL');

    // Muda a config (tira a ES2 e muda a tabela de pontos) e cancela uma inscrição, sem reabrir o dia.
    const config = { ...ENDURO_TEMPLATE, specials: [ENDURO_TEMPLATE.specials[0]!, ENDURO_TEMPLATE.specials[2]!], points: [100, 90] };
    const salvo = await org('PUT', `/api/events/${event.id}/categories/${ec.id}/rules`, { config, reason: 'Retirada a ES2 do percurso' });
    expect(salvo.statusCode).toBe(200);
    await db.registration.update({ where: { id: b }, data: { status: 'EXPIRED' } });

    const depois = await grid();
    expect(depois).toEqual(antes);
    expect(depois.specials.map((s) => s.key)).toEqual([ES1, ES2, ES3]);
    expect(depois.rows.map((r) => r.registrationId)).toEqual([a, b]);
  });
});

describe('dia oficializado e permissões', () => {
  it('com oficial vigente: 409 RESULT_OFFICIAL, estado OFFICIAL na grade; reaberto volta a aceitar', async () => {
    const { event, ec, reg, post, grid } = await setup();
    const a = await reg('Ana', '1');
    await post({ times: [t(a, ES1, 60_000)] });
    const user = await db.user.findFirstOrThrow({ where: { role: 'ORGANIZER' } });
    const official = await db.officialResult.create({
      data: { eventId: event.id, eventCategoryId: ec.id, day: DAY, revision: 1, officializedAt: new Date(), officializedById: user.id, eventCount: 0, snapshot: {} },
    });
    const res = await post({ times: [t(a, ES2, 61_000)] });
    expect(res.statusCode).toBe(409);
    expect(res.json()).toMatchObject({ code: 'RESULT_OFFICIAL', message: 'Este resultado está oficializado. Reabra para corrigir.' });
    expect(await grid()).toMatchObject({ state: 'OFFICIAL', officialResultId: official.id });

    await db.officialResult.update({ where: { id: official.id }, data: { reopenedAt: new Date(), reopenedById: user.id, reopenReason: 'Recurso aceito' } });
    expect((await post({ times: [t(a, ES2, 61_000)] })).statusCode).toBe(200);
  });

  it('PILOT e TIMEKEEPER recebem 403; organizador pode', async () => {
    const { reg, post, url } = await setup();
    const a = await reg('Ana', '1');
    for (const role of ['PILOT', 'TIMEKEEPER'] as const) {
      const who = await actingAs(app, db, role);
      expect((await post({ times: [t(a, ES1, 60_000)] }, DAY, who)).statusCode).toBe(403);
      expect((await who('GET', url())).statusCode).toBe(403);
    }
    expect((await post({ times: [t(a, ES1, 60_000)] }, DAY, org)).statusCode).toBe(200);
  });
});

describe('GET /events/:id/results', () => {
  it('inclui o item do enduro: PENDING sem tempo (primeiro dia), READY com tempo, OFFICIAL com oficial', async () => {
    const { event, ec, reg, post } = await setup();
    const list = async () => ((await org('GET', `/api/events/${event.id}/results`)).json() as CategoryDaySummaryDto[]).filter((i) => i.eventCategoryId === ec.id);
    expect(await list()).toMatchObject([{ day: DAY, state: 'PENDING', categoryName: 'Enduro Pro', modality: 'ENDURO', heatsTotal: 0 }]);

    const a = await reg('Ana', '1');
    await post({ times: [t(a, ES1, 60_000)] }, DAY2);
    expect(await list()).toMatchObject([{ day: DAY2, state: 'READY' }]);

    const user = await db.user.findFirstOrThrow({ where: { role: 'ORGANIZER' } });
    await db.officialResult.create({
      data: { eventId: event.id, eventCategoryId: ec.id, day: DAY2, revision: 1, officializedAt: new Date(), officializedById: user.id, eventCount: 0, snapshot: {} },
    });
    const [item] = await list();
    expect(item).toMatchObject({ day: DAY2, state: 'OFFICIAL' });
    expect(item!.current).toMatchObject({ revision: 1, reopenedAt: null });
  });
});

describe('controles de horário (CH)', () => {
  it('grade sem CH na config: listas vazias, penalidade padrão, sem grid e linhas sem largada', async () => {
    const { reg, grid } = await setup();
    await reg('Ana', '1');
    const g = await grid();
    expect(g).toMatchObject({ controls: [], chPenalty: DEFAULT_CH_PENALTY, startGridGenerated: false, timeZone: 'America/Sao_Paulo' });
    expect(g.rows[0]).toMatchObject({ startAt: null, controls: {}, result: { chPenaltyMs: 0, controls: [] } });
  });

  it('grava passagens: largada do grid (truncada ao minuto), desvio, atraso/adiantamento, fora do tempo máximo e fora do grid', async () => {
    const { reg, post, grid, startGrid } = await setup({ config: CONFIG_CH });
    const a = await reg('Ana', '1');
    const b = await reg('Bruno', '2');
    const c = await reg('Carla', '3');
    await startGrid(); // Ana 08:00:00, Bruno 08:00:30 (minuto 08:00), Carla 08:01:00
    const d = await reg('Davi', '4'); // confirmado depois: fora do grid
    const specials = (id: string, ms: number) => [t(id, ES1, ms), t(id, ES2, ms), t(id, ES3, ms)];
    const res = await post({
      times: [
        ...specials(a, 62_000),
        t(a, CH1, hm(9, 2)), // +2 min, 1 de tolerância: 1 min de atraso = 30 s
        t(a, CH2, hm(9, 57)), // −3 min, 1 de tolerância: 2 min de adiantamento = 2 min
        ...specials(b, 61_000),
        t(b, CH1, hm(9, 0)),
        t(b, CH2, hm(10, 0)),
        ...specials(c, 50_000),
        t(c, CH1, hm(9, 41)), // +40 min: passou do máximo de 30
        t(c, CH2, hm(10, 1)),
        ...specials(d, 40_000), // fora do grid e sem largada digitada: sem CH, fica INCOMPLETE
      ],
    });
    expect(res.statusCode).toBe(200);
    const g = res.json() as EnduroGridDto;
    expect(g).toMatchObject({ controls: CONFIG_CH.controls, chPenalty: CONFIG_CH.chPenalty, startGridGenerated: true });
    const [ra, rb, rc, rd] = g.rows;
    expect(ra).toMatchObject({
      startAt: '2027-03-13T11:00:00.000Z',
      times: { [ES1]: 62_000, [ES2]: 62_000, [ES3]: 62_000 },
      controls: { [CH1]: 542, [CH2]: 597 },
      result: {
        position: 2,
        totalMs: 186_000 + 150_000,
        gapMs: 336_000 - 183_000,
        status: 'FINISHED',
        chPenaltyMs: 150_000,
        controls: [
          { passage: 542, deviation: 2, penaltyMs: 30_000 },
          { passage: 597, deviation: -3, penaltyMs: 120_000 },
        ],
      },
    });
    expect(Object.keys(ra!.times)).toEqual([ES1, ES2, ES3]);
    expect(rb).toMatchObject({ startAt: '2027-03-13T11:00:30.000Z', result: { position: 1, totalMs: 183_000, chPenaltyMs: 0, controls: [{ deviation: 0 }, { deviation: 0 }] } });
    expect(rc).toMatchObject({ startAt: '2027-03-13T11:01:00.000Z', result: { position: null, status: 'OUT_OF_TIME', points: 0, controls: [{ passage: 581, deviation: 40 }, { deviation: 0 }] } });
    expect(rd).toMatchObject({ startAt: null, controls: {}, result: { position: null, status: 'INCOMPLETE', controls: [null, null], chPenaltyMs: 0 } });
    expect(await grid()).toEqual(g);
    const stored = await db.enduroStageTime.findFirstOrThrow({ where: { registrationId: a, specialKey: CH1 } });
    expect(stored.timeMs).toBe(hm(9, 2));
  });

  it('sem grid (opcional): o CH é gravado e só conta depois da largada digitada', async () => {
    const { reg, post, grid } = await setup({ config: CONFIG_CH });
    const a = await reg('Ana', '1');
    const specials = [t(a, ES1, 60_000), t(a, ES2, 60_000), t(a, ES3, 60_000)];
    const res = await post({ times: [...specials, t(a, CH1, hm(9, 0)), t(a, CH2, hm(10, 0))] });
    expect(res.statusCode).toBe(200);
    const before = res.json() as EnduroGridDto;
    expect(before.startGridGenerated).toBe(false);
    expect(before.rows[0]).toMatchObject({ startAt: null, typedStartMinute: null, controls: { [CH1]: 540, [CH2]: 600 }, result: { status: 'INCOMPLETE', controls: [null, null] } });

    const started = await post({ times: [t(a, START_KEY, hm(8, 0))] });
    expect(started.statusCode).toBe(200);
    const row = (started.json() as EnduroGridDto).rows[0]!;
    expect(row).toMatchObject({
      startAt: '2027-03-13T11:00:00.000Z', // 08:00 em São Paulo
      typedStartMinute: 480,
      times: { [ES1]: 60_000, [ES2]: 60_000, [ES3]: 60_000 }, // a largada não vira especial
      result: { status: 'FINISHED', position: 1, chPenaltyMs: 0, controls: [{ passage: 540, deviation: 0 }, { passage: 600, deviation: 0 }] },
    });
    expect(Object.keys(row.times)).toEqual([ES1, ES2, ES3]);
    expect(await grid()).toEqual(started.json());
  });

  it('largada digitada vale no lugar da do grid; piloto fora do grid também pode largar', async () => {
    const { reg, post, startGrid } = await setup({ config: CONFIG_CH });
    const a = await reg('Ana', '1');
    const b = await reg('Bruno', '2');
    await startGrid(); // Ana 08:00:00, Bruno 08:00:30
    const d = await reg('Davi', '4'); // confirmado depois do grid
    const res = await post({ times: [t(b, START_KEY, hm(8, 10)), t(b, CH1, hm(9, 10)), t(d, START_KEY, hm(8, 20)), t(d, CH1, hm(9, 20))] });
    expect(res.statusCode).toBe(200);
    const rows = new Map((res.json() as EnduroGridDto).rows.map((r) => [r.registrationId, r]));
    expect(rows.get(a)).toMatchObject({ startAt: '2027-03-13T11:00:00.000Z', typedStartMinute: null });
    expect(rows.get(b)).toMatchObject({ startAt: '2027-03-13T11:10:00.000Z', typedStartMinute: 490, result: { controls: [{ passage: 550, deviation: 0 }, null] } });
    expect(rows.get(d)).toMatchObject({ startAt: '2027-03-13T11:20:00.000Z', typedStartMinute: 500, result: { controls: [{ passage: 560, deviation: 0 }, null] } });
  });

  it('largada digitada: horário em minutos inteiros e correção com motivo', async () => {
    const { reg, post } = await setup({ config: CONFIG_CH });
    const a = await reg('Ana', '1');
    const bad = await post({ times: [t(a, START_KEY, hm(8, 0) + 30_000)] });
    expect(bad.statusCode).toBe(400);
    expect((await post({ times: [t(a, START_KEY, hm(8, 0))] })).statusCode).toBe(200);
    expect((await post({ times: [t(a, START_KEY, hm(8, 5))] })).statusCode).toBe(400); // sem motivo
    const fixed = await post({ times: [t(a, START_KEY, hm(8, 5), MOTIVO)] });
    expect(fixed.statusCode).toBe(200);
    expect((fixed.json() as EnduroGridDto).rows[0]!.typedStartMinute).toBe(485);
  });

  it('apagar passagem (null) é permitido mesmo fora do grid, para limpar dado antigo', async () => {
    const { ec, reg, post, grid, startGrid } = await setup({ config: CONFIG_CH });
    await reg('Ana', '1');
    await startGrid();
    const d = await reg('Davi', '4');
    // Passagem gravada antes da regra (dado legado), direto no banco.
    const user = await db.user.findFirstOrThrow({ where: { role: 'SECRETARY' } });
    await db.enduroStageTime.create({ data: { eventCategoryId: ec.id, day: DAY, registrationId: d, specialKey: CH1, timeMs: hm(9, 0), createdById: user.id } });
    expect((await grid()).rows.find((r) => r.registrationId === d)!.controls).toEqual({ [CH1]: 540 });
    const res = await post({ times: [t(d, CH1, null, MOTIVO)] });
    expect(res.statusCode).toBe(200);
    expect((res.json() as EnduroGridDto).rows.find((r) => r.registrationId === d)!.controls).toEqual({});
  });

  it('CH removido das regras: a passagem fica guardada, mas sai de row.controls', async () => {
    const { event, ec, reg, post, grid, startGrid } = await setup({ config: CONFIG_CH });
    const a = await reg('Ana', '1');
    await startGrid();
    await post({ times: [t(a, CH1, hm(9, 0)), t(a, CH2, hm(10, 0))] });
    const config = { ...CONFIG_CH, controls: [CONFIG_CH.controls[1]!] };
    expect((await org('PUT', `/api/events/${event.id}/categories/${ec.id}/rules`, { config, reason: 'CH1 retirado do percurso' })).statusCode).toBe(200);
    const g = await grid();
    expect(g.rows[0]!.controls).toEqual({ [CH2]: 600 });
    expect(await db.enduroStageTime.count()).toBe(2);
  });

  it('corrigir passagem exige motivo e audita; apagar com motivo some da grade', async () => {
    const { reg, post, startGrid } = await setup({ config: CONFIG_CH });
    const a = await reg('Ana', '1');
    await startGrid();
    await post({ times: [t(a, CH1, hm(9, 0))] });
    const sem = await post({ times: [t(a, CH1, hm(9, 5))] });
    expect(sem.statusCode).toBe(400);
    expect(sem.json().details).toEqual([{ field: 'times.0.reason', message: 'Informe o motivo para corrigir um tempo já digitado.' }]);
    const res = await post({ times: [t(a, CH1, hm(9, 5), MOTIVO)] });
    expect((res.json() as EnduroGridDto).rows[0]!.controls).toEqual({ [CH1]: 545 });
    const audit = await db.auditLog.findFirstOrThrow({ where: { action: 'time.correct' } });
    expect(audit).toMatchObject({ reason: MOTIVO, before: { timeMs: hm(9, 0) }, after: { timeMs: hm(9, 5) } });
    const apagado = await post({ times: [t(a, CH1, null, MOTIVO)] });
    expect((apagado.json() as EnduroGridDto).rows[0]!.controls).toEqual({});
  });

  it('validações: horário do CH em minutos inteiros de 00:00 a 23:59, CH fora da config; especial e outra chave seguem como antes', async () => {
    const { reg, post, startGrid } = await setup({ config: CONFIG_CH });
    const a = await reg('Ana', '1');
    await startGrid();
    for (const ms of [30_000, -60_000, 86_400_000, 1.5, hm(9, 0) + 1]) {
      const res = await post({ times: [t(a, CH1, ms)] });
      expect(res.statusCode).toBe(400);
      expect(res.json().details).toEqual([{ field: 'times.0.timeMs', message: 'Horário inválido.' }]);
    }
    const key = await post({ times: [t(a, 'ch_naoexist', hm(9, 0))] });
    expect(key.statusCode).toBe(400);
    expect(key.json().details).toEqual([{ field: 'times.0.specialKey', message: 'CH não existe nas regras atuais da categoria.' }]);
    const zero = await post({ times: [t(a, ES1, 0)] });
    expect(zero.json().details).toEqual([{ field: 'times.0.timeMs', message: 'O tempo mínimo é 1 segundo.' }]);
    const outra = await post({ times: [t(a, 'xx', 86_400_001)] });
    expect(outra.json().details).toEqual([{ field: 'times.0.timeMs', message: 'O tempo máximo é 24 horas.' }]);
    expect(await db.enduroStageTime.count()).toBe(0);

    expect((await post({ times: [t(a, CH1, 0), t(a, CH2, hm(23, 59))] })).statusCode).toBe(200);
    expect(await db.enduroStageTime.count()).toBe(2);
  });

  it('config antiga sem os campos de CH continua válida e calcula como antes', async () => {
    const { controls: _c, chPenalty: _p, ...legacy } = ENDURO_TEMPLATE;
    const { reg, post } = await setup({ config: legacy });
    const a = await reg('Ana', '1');
    const g = (await post({ times: [t(a, ES1, 60_000), t(a, ES2, 61_000), t(a, ES3, 62_000)] })).json() as EnduroGridDto;
    expect(g).toMatchObject({ controls: [], chPenalty: DEFAULT_CH_PENALTY });
    expect(g.rows[0]!.result).toMatchObject({ position: 1, totalMs: 183_000, status: 'FINISHED', chPenaltyMs: 0, controls: [] });
  });
});
