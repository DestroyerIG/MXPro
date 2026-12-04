import type { PrismaClient } from '@mxpro/db';
import { MOTOCROSS_TEMPLATE, type TimingEventInput } from '@mxpro/rules-engine';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { actingAs, createUser, integrationApp, resetDb, testDb } from './db-helpers.ts';

/** Rotas públicas do ao vivo (fase 6a, spec §5.3): evento, bateria, geral do dia e evento atual. Banco real. */

let db: PrismaClient;
let app: Awaited<ReturnType<typeof integrationApp>>;
let org: Awaited<ReturnType<typeof actingAs>>;
let seq = 0;
let pilots = 0;
const now = new Date('2027-03-13T15:00:00Z');
const T0 = Date.parse('2027-03-13T15:00:00Z');
const DAY_MS = 86_400_000;

beforeAll(() => {
  db = testDb();
});
afterAll(async () => {
  await db.$disconnect();
});
beforeEach(async () => {
  await app?.close();
  await resetDb(db);
  // Sem cache: estes testes gravam direto no banco (sem passar pela ingestão que invalida o cache).
  app = await integrationApp(db, {}, { now: () => now, liveOptions: { cacheTtlMs: 0 } });
  org = await actingAs(app, db, 'ORGANIZER');
});

const uuid = () => `019a8f00-0000-7000-8000-${String(++seq).padStart(12, '0')}`;
const get = (url: string) => app.inject({ method: 'GET', url });

async function newEvent(name: string, startDate: string, endDate: string, status: 'PUBLISHED' | 'DRAFT' | 'FINISHED' = 'PUBLISHED') {
  const ev = (await org('POST', '/api/events', { name, startDate, endDate, venue: 'Pista', city: 'Lages', state: 'SC' })).json();
  await db.event.update({ where: { id: ev.id }, data: { status } });
  return ev as { id: string };
}

async function setup(opts: { status?: 'PUBLISHED' | 'DRAFT' } = {}) {
  const ev = await newEvent('Etapa 2', '2027-03-13', '2027-03-14', opts.status ?? 'PUBLISHED');
  const cat = (await org('POST', '/api/categories', { name: 'MX2' })).json();
  const ec = (await org('POST', `/api/events/${ev.id}/categories`, { categoryId: cat.id, modality: 'MOTOCROSS', entryFeeCents: 15000 })).json();
  await org('PUT', `/api/events/${ev.id}/categories/${ec.id}/rules`, { config: MOTOCROSS_TEMPLATE });
  const v1 = await db.raceConfigVersion.findFirstOrThrow({ where: { eventCategoryId: ec.id } });
  const v2 = await db.raceConfigVersion.create({ data: { eventCategoryId: ec.id, version: 2, config: { ...MOTOCROSS_TEMPLATE, points: [50, 40, 30] } } });
  const tk = await createUser(db, { email: 'tk@mxpro.test', role: 'TIMEKEEPER' });
  const reg = async (raceNumber: string, name: string, team: string | null) => {
    const pilot = await createUser(db, { email: `piloto${++pilots}@mxpro.test`, role: 'PILOT', name });
    return db.registration.create({
      data: { eventId: ev.id, eventCategoryId: ec.id, pilotId: pilot.id, raceNumber, bike: 'Honda CRF 250F', team, entryFeeCents: 15000, status: 'CONFIRMED', confirmedAt: now },
    });
  };
  const a = await reg('14', 'Ricardo Martins da Silva', 'Equipe Alfa');
  const b = await reg('22', 'Bruno Costa', null);
  const heat = async (name: string, scheduledAt?: string) => {
    const h = (await org('POST', `/api/events/${ev.id}/heats`, { name, eventCategoryIds: [ec.id] })).json();
    if (scheduledAt) await db.heat.update({ where: { id: h.id }, data: { scheduledAt: new Date(scheduledAt) } });
    await db.gridPosition.createMany({
      data: [
        { heatId: h.id, registrationId: a.id, position: 1 },
        { heatId: h.id, registrationId: b.id, position: 2 },
      ],
    });
    return h as { id: string };
  };
  const put = (heatId: string, type: TimingEventInput['type'], at: number, registrationId: string | null, payload: object = {}) =>
    db.timingEvent.create({
      data: { id: uuid(), heatId, registrationId, type, deviceTimestamp: new Date(at), source: 'MANUAL', deviceId: 'tablet-1', createdById: tk.id, payload },
    });
  /** Corre a bateria: `first` passa na frente, bandeirada opcional. */
  const run = async (heatId: string, versionId: string, start: number, first: { id: string }, second: { id: string }, flag = true) => {
    await put(heatId, 'HEAT_START', start, null, { configVersionIds: [versionId] });
    await put(heatId, 'LAP_PASS', start + 60_000, first.id);
    await put(heatId, 'LAP_PASS', start + 62_000, second.id);
    if (flag) await put(heatId, 'FINISH_FLAG', start + 70_000, null);
  };
  return { ev, cat, ec, v1, v2, a, b, heat, put, run };
}

describe('rotas públicas do ao vivo', () => {
  it('cada rota responde 200 com o formato esperado', async () => {
    const s = await setup();
    const h1 = await s.heat('Bateria 1');
    await s.run(h1.id, s.v1.id, T0, s.a, s.b);
    await db.eventSponsor.create({ data: { eventId: s.ev.id, name: 'Patrocinador', logoUrl: 'https://x.test/logo.png', position: 0 } });

    const current = await get('/api/public/live/current');
    expect(current.statusCode).toBe(200);
    expect(current.headers['cache-control']).toBe('public, max-age=2');
    expect(current.json()).toEqual({ eventId: s.ev.id });

    const event = await get(`/api/public/live/events/${s.ev.id}`);
    expect(event.statusCode).toBe(200);
    expect(event.json()).toMatchObject({
      id: s.ev.id,
      name: 'Etapa 2',
      startDate: '2027-03-13',
      endDate: '2027-03-14',
      timeZone: 'America/Sao_Paulo',
      categories: [{ id: s.cat.id, name: 'MX2', modality: 'MOTOCROSS' }],
      days: ['2027-03-13'],
      onAirHeatId: h1.id,
      sponsors: [{ name: 'Patrocinador', logoUrl: 'https://x.test/logo.png' }],
      heats: [{ id: h1.id, name: 'Bateria 1', status: 'FINISHED', startedAt: T0, day: '2027-03-13', categoryIds: [s.cat.id] }],
    });

    const heat = await get(`/api/public/live/heats/${h1.id}`);
    expect(heat.statusCode).toBe(200);
    expect(heat.headers['cache-control']).toBe('public, max-age=2');
    expect(heat.json()).toMatchObject({ heat: { id: h1.id, status: 'FINISHED', finished: true }, version: now.getTime() });
    expect(heat.json().categories[0].rows.map((r: { raceNumber: string }) => r.raceNumber)).toEqual(['14', '22']);

    const day = await get(`/api/public/live/events/${s.ev.id}/categories/${s.cat.id}/day`);
    expect(day.statusCode).toBe(200);
    expect(day.json()).toMatchObject({ categoryId: s.cat.id, day: '2027-03-13', heatIds: [h1.id], provisional: false });
    expect(day.json().rows[0]).toMatchObject({ position: 1, raceNumber: '14', totalPoints: 25 });
  });

  it('evento em rascunho responde 404 em todas as rotas', async () => {
    const s = await setup({ status: 'DRAFT' });
    const h1 = await s.heat('Bateria 1');
    const base = `/api/public/live`;
    for (const [url, code] of [
      [`${base}/events/${s.ev.id}`, 'EVENT_NOT_FOUND'],
      [`${base}/heats/${h1.id}`, 'HEAT_NOT_FOUND'],
      [`${base}/events/${s.ev.id}/categories/${s.cat.id}/day`, 'EVENT_NOT_FOUND'],
    ] as const) {
      const res = await get(url);
      expect(res.statusCode, url).toBe(404);
      expect(res.json().code).toBe(code);
    }
    expect((await get(`${base}/current`)).json()).toEqual({ eventId: null });
  });

  it('ids inexistentes: categoria fora do evento e bateria desconhecida dão 404', async () => {
    const s = await setup();
    const other = (await org('POST', '/api/categories', { name: 'MX1' })).json();
    const res = await get(`/api/public/live/events/${s.ev.id}/categories/${other.id}/day`);
    expect(res.statusCode).toBe(404);
    expect(res.json().code).toBe('CATEGORY_NOT_FOUND');
    expect((await get(`/api/public/live/heats/${uuid()}`)).json().code).toBe('HEAT_NOT_FOUND');
  });

  it('nenhum JSON traz e-mail, moto ou nascimento; em INITIALS também não há nome completo', async () => {
    const s = await setup();
    const h1 = await s.heat('Bateria 1');
    await s.run(h1.id, s.v1.id, T0, s.a, s.b);
    const urls = [
      `/api/public/live/events/${s.ev.id}`,
      `/api/public/live/heats/${h1.id}`,
      `/api/public/live/events/${s.ev.id}/categories/${s.cat.id}/day`,
    ];
    const forbidden = [/@/, /mxpro\.test/, /Honda/i, /CRF/i, /birth/i, /nascimento/i, /cpf/i, /phone|telefone/i];
    for (const url of urls) {
      const body = (await get(url)).body;
      for (const re of forbidden) expect(body, `${url} ${re}`).not.toMatch(re);
      if (!url.includes('/events/') || url.includes('/day')) expect(body).toContain('Ricardo Martins da Silva');
    }
    await db.settings.create({ data: { id: 1, brandName: 'MX', primaryColor: '#cc0000', publicNameDisplay: 'INITIALS' } });
    for (const url of urls.slice(1)) {
      const body = (await get(url)).body;
      expect(body, url).not.toContain('Ricardo');
      expect(body, url).not.toContain('Martins');
      expect(body, url).not.toContain('Bruno');
      expect(body, url).toContain('R. M. S.');
    }
  });

  it('onAirHeatId: IN_PROGRESS vence FINISHED; sem largada nenhuma é null', async () => {
    const s = await setup();
    const h1 = await s.heat('Bateria 1', '2027-03-13T14:00:00Z');
    const h2 = await s.heat('Bateria 2', '2027-03-13T16:00:00Z');
    const onAir = async () => (await get(`/api/public/live/events/${s.ev.id}`)).json().onAirHeatId;

    expect(await onAir()).toBeNull();
    await s.run(h1.id, s.v1.id, T0, s.a, s.b); // terminou
    expect(await onAir()).toBe(h1.id);
    await s.run(h2.id, s.v1.id, T0 + 3_600_000, s.a, s.b, false); // em andamento
    expect(await onAir()).toBe(h2.id);
    await s.put(h2.id, 'FINISH_FLAG', T0 + 3_700_000, null);
    expect(await onAir()).toBe(h2.id); // as duas terminaram: a de bandeirada mais recente
  });

  it('geral do dia: duas baterias com configs diferentes somam os pontos de cada uma', async () => {
    const s = await setup();
    const h1 = await s.heat('Bateria 1');
    const h2 = await s.heat('Bateria 2');
    await s.run(h1.id, s.v1.id, T0, s.a, s.b); // a 1º (25), b 2º (22)
    await s.run(h2.id, s.v2.id, T0 + 3_600_000, s.b, s.a); // b 1º (50), a 2º (40)

    const day = (await get(`/api/public/live/events/${s.ev.id}/categories/${s.cat.id}/day`)).json();
    expect(day.heatIds).toEqual([h1.id, h2.id]);
    expect(day.provisional).toBe(false);
    expect(day.rows.map((r: { raceNumber: string; totalPoints: number; position: number }) => [r.position, r.raceNumber, r.totalPoints])).toEqual([
      [1, '22', 72],
      [2, '14', 65],
    ]);
    expect(day.rows[0].heats.map((h: { points: number }) => h.points)).toEqual([22, 50]);
  });

  it('provisional: true com a 2ª bateria SCHEDULED, false quando as duas terminam', async () => {
    const s = await setup();
    const h1 = await s.heat('Bateria 1', '2027-03-13T14:00:00Z');
    const h2 = await s.heat('Bateria 2', '2027-03-13T18:00:00Z');
    const url = `/api/public/live/events/${s.ev.id}/categories/${s.cat.id}/day`;
    await s.run(h1.id, s.v1.id, T0, s.a, s.b);

    const before = (await get(url)).json();
    expect(before.provisional).toBe(true);
    expect(before.heatIds).toEqual([h1.id]); // a não largada não soma pontos

    await s.run(h2.id, s.v1.id, T0 + 3_600_000, s.a, s.b);
    expect((await get(url)).json().provisional).toBe(false);
  });

  it('?dia malformado dá 400 INVALID_DAY', async () => {
    const s = await setup();
    for (const dia of ['2027-13-40', 'ontem', '2027-02-30']) {
      const res = await get(`/api/public/live/events/${s.ev.id}/categories/${s.cat.id}/day?dia=${dia}`);
      expect(res.statusCode, dia).toBe(400);
      expect(res.json().code).toBe('INVALID_DAY');
    }
  });

  it('sem nenhuma bateria com dia, o geral dá 404 DAY_NOT_FOUND', async () => {
    const s = await setup();
    await s.heat('Bateria 1'); // sem horário e sem largada
    const res = await get(`/api/public/live/events/${s.ev.id}/categories/${s.cat.id}/day`);
    expect(res.statusCode).toBe(404);
    expect(res.json().code).toBe('DAY_NOT_FOUND');
  });

  it('evento de dois dias: days tem 2 itens e o geral de cada dia só soma as baterias dele', async () => {
    const s = await setup();
    const h1 = await s.heat('Bateria 1');
    const h2 = await s.heat('Bateria 2');
    await s.run(h1.id, s.v1.id, T0, s.a, s.b);
    await s.run(h2.id, s.v1.id, T0 + DAY_MS, s.b, s.a);

    const event = (await get(`/api/public/live/events/${s.ev.id}`)).json();
    expect(event.days).toEqual(['2027-03-13', '2027-03-14']);

    const url = `/api/public/live/events/${s.ev.id}/categories/${s.cat.id}/day`;
    const d1 = (await get(`${url}?dia=2027-03-13`)).json();
    expect(d1.heatIds).toEqual([h1.id]);
    expect(d1.rows[0]).toMatchObject({ raceNumber: '14', totalPoints: 25 });
    const d2 = (await get(`${url}?dia=2027-03-14`)).json();
    expect(d2.heatIds).toEqual([h2.id]);
    expect(d2.rows[0]).toMatchObject({ raceNumber: '22', totalPoints: 25 });
    // Sem `dia`: hoje (13/03) está em days.
    expect((await get(url)).json().day).toBe('2027-03-13');
  });

  it('/current escolhe o evento em andamento; senão o de início mais próximo', async () => {
    const past = await newEvent('Etapa 1', '2027-01-10', '2027-01-10');
    const next = await newEvent('Etapa 3', '2027-03-20', '2027-03-20');
    await newEvent('Rascunho', '2027-03-13', '2027-03-13', 'DRAFT');
    const current = async () => (await get('/api/public/live/current')).json().eventId;

    expect(await current()).toBe(next.id); // nenhum em andamento: o mais próximo (7 dias) vence o de 62 dias
    const running = await newEvent('Etapa 2', '2027-03-12', '2027-03-14');
    expect(await current()).toBe(running.id);
    expect(past.id).not.toBe(running.id);
  });
  it('a version da bateria no resumo do evento sobe depois de uma correção numa bateria FINISHED', async () => {
    const s = await setup();
    const h1 = await s.heat('Bateria 1');
    await s.run(h1.id, s.v1.id, T0, s.a, s.b);
    const versionOf = async () => (await get(`/api/public/live/events/${s.ev.id}`)).json().heats.find((h: { id: string }) => h.id === h1.id).version;
    const before = await versionOf();
    expect((await get(`/api/public/live/heats/${h1.id}`)).json().version).toBeGreaterThan(0);

    const res = await org('POST', `/api/events/${s.ev.id}/heats/${h1.id}/corrections/penalty`, {
      registrationId: s.a.id,
      penaltyMs: 10_000,
      reason: 'Corte de pista na curva 3',
    });
    expect(res.statusCode).toBe(201);
    expect(await versionOf()).toBeGreaterThan(before);
  });

  it('PUBLIC_RATE_LIMIT_PER_MIN=2: o 3º GET público no minuto dá 429', async () => {
    await app.close();
    app = await integrationApp(db, { PUBLIC_RATE_LIMIT_PER_MIN: '2' }, { now: () => now, liveOptions: { cacheTtlMs: 0 } });
    expect((await get('/api/public/live/current')).statusCode).toBe(200);
    expect((await get('/api/public/live/current')).statusCode).toBe(200);
    expect((await get('/api/public/live/current')).statusCode).toBe(429);
  });
});
