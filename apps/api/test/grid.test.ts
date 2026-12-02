import type { PrismaClient } from '@mxpro/db';
import { MOTOCROSS_TEMPLATE, buildGrid } from '@mxpro/rules-engine';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { generateHeatGrid } from '../src/events/grid.service.ts';
import { actingAs, createUser, integrationApp, resetDb, testDb } from './db-helpers.ts';

/** Grid de largada (passo 6.7): todos os pagos entram; ordem pela regra de largada da categoria. */

let db: PrismaClient;
let app: Awaited<ReturnType<typeof integrationApp>>;
let org: Awaited<ReturnType<typeof actingAs>>;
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
  now = new Date('2027-02-01T12:00:00Z');
  app = await integrationApp(db, {}, { now: () => now });
  org = await actingAs(app, db, 'ORGANIZER');
});

async function category(eventId: string, name: string, modality = 'MOTOCROSS') {
  const cat = (await org('POST', '/api/categories', { name })).json();
  return (await org('POST', `/api/events/${eventId}/categories`, { categoryId: cat.id, modality, entryFeeCents: 15000 })).json();
}

async function register(eventId: string, ecId: string, raceNumber: string, data: Record<string, unknown> = {}) {
  const pilot = await createUser(db, { email: `p${++pilots}@mxpro.test`, role: 'PILOT', name: `Piloto ${raceNumber}` });
  return db.registration.create({
    data: {
      eventId,
      eventCategoryId: ecId,
      pilotId: pilot.id,
      raceNumber,
      bike: 'Honda',
      entryFeeCents: 15000,
      status: 'CONFIRMED',
      confirmedAt: now,
      ...data,
    },
  });
}

/** Evento com MX2 numa bateria: 3 pagos (inscritos em horários diferentes), 1 aguardando Pix e 1 em outra categoria. */
async function setup() {
  const event = (
    await org('POST', '/api/events', { name: 'Etapa 2', startDate: '2027-03-13', endDate: '2027-03-13', venue: 'Pista', city: 'Lages', state: 'SC' })
  ).json();
  const mx2 = await category(event.id, 'MX2');
  const mx1 = await category(event.id, 'MX1');
  const heat = (await org('POST', `/api/events/${event.id}/heats`, { name: 'Bateria 1', eventCategoryIds: [mx2.id] })).json();
  const r27 = await register(event.id, mx2.id, '27', { createdAt: new Date('2027-01-20T10:00:00Z'), inspectionStatus: 'APPROVED', inspectedAt: now });
  const r14 = await register(event.id, mx2.id, '14', { createdAt: new Date('2027-01-18T10:00:00Z') });
  const r88 = await register(event.id, mx2.id, '88', { createdAt: new Date('2027-01-25T10:00:00Z') });
  await register(event.id, mx2.id, '19', { status: 'PENDING_PAYMENT', confirmedAt: null, holdExpiresAt: new Date(now.getTime() + 600_000) });
  await register(event.id, mx1.id, '72');
  return { event, mx2, mx1, heat, r27, r14, r88, url: `/api/events/${event.id}/heats/${heat.id}/grid` };
}

describe('antes de gerar', () => {
  it('mostra a regra (sorteio, padrão do Motocross), quantos pagos entrariam e que ainda não há grid', async () => {
    const { url } = await setup();
    const res = await org('GET', url);
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ method: 'GRID_DRAW', methodProblem: null, generated: null, positions: [], paidCount: 3, stale: false, canGenerate: true });
    expect(res.json().missing.map((m: { raceNumber: string }) => m.raceNumber)).toEqual(['14', '27', '88']);
  });
});

describe('gerar o grid', () => {
  it('sorteio: só os pagos, semente gravada, registro na auditoria; a vistoria vem junto para conferir na largada', async () => {
    const { url, heat } = await setup();
    const sec = await actingAs(app, db, 'SECRETARY');
    const res = await sec('POST', url, {});
    expect(res.statusCode).toBe(200);
    const grid = res.json();
    expect(grid.generated).toMatchObject({ method: 'GRID_DRAW', generatedAt: now.toISOString(), generatedBy: { name: 'Usuário de Teste' } });
    expect(typeof grid.generated.seed).toBe('number');
    expect(grid.positions.map((p: { position: number }) => p.position)).toEqual([1, 2, 3]);
    expect(grid.positions.map((p: { raceNumber: string }) => p.raceNumber).sort()).toEqual(['14', '27', '88']);
    expect(grid.positions.find((p: { raceNumber: string }) => p.raceNumber === '27').inspectionStatus).toBe('APPROVED');
    expect(grid).toMatchObject({ missing: [], stale: false });
    const [log] = await db.auditLog.findMany({ where: { entityId: heat.id } });
    expect(log).toMatchObject({ action: 'grid.generate', after: { method: 'GRID_DRAW', seed: grid.generated.seed } });
  });

  it('a semente reproduz o mesmo grid (auditoria do sorteio)', async () => {
    const { event, heat } = await setup();
    const user = { id: (await createUser(db, { email: 'o@mxpro.test', role: 'ORGANIZER' })).id, name: 'O', email: 'o@mxpro.test', role: 'ORGANIZER' as const };
    const a = await generateHeatGrid(db, event.id, heat.id, user, now, 987_654);
    const b = await generateHeatGrid(db, event.id, heat.id, user, now, 987_654);
    expect(b.positions.map((p) => p.raceNumber)).toEqual(a.positions.map((p) => p.raceNumber));
    // E é exatamente o que o motor de regras calcula com os mesmos dados.
    const paid = await db.registration.findMany({ where: { raceNumber: { in: ['14', '27', '88'] } } });
    const expected = buildGrid('GRID_DRAW', paid.map((r) => ({ registrationId: r.id, registeredAtMs: r.createdAt.getTime() })), 987_654);
    expect(a.positions.map((p) => p.registrationId)).toEqual(expected);
  });

  it('a bateria largou entre a checagem e a trava: re-checa depois do FOR UPDATE e não mexe no grid', async () => {
    const { event, heat } = await setup();
    const user = { id: (await createUser(db, { email: 'o@mxpro.test', role: 'ORGANIZER' })).id, name: 'O', email: 'o@mxpro.test', role: 'ORGANIZER' as const };
    // O 1º lote do cronometrista (que muda a bateria para "em andamento") chega logo antes da transação.
    const racing = new Proxy(db, {
      get(target, prop, receiver) {
        if (prop !== '$transaction') return Reflect.get(target, prop, receiver);
        return async (fn: Parameters<PrismaClient['$transaction']>[0]) => {
          await target.heat.update({ where: { id: heat.id }, data: { status: 'IN_PROGRESS' } });
          return target.$transaction(fn as never);
        };
      },
    });
    await expect(generateHeatGrid(racing, event.id, heat.id, user, now, 1)).rejects.toMatchObject({ code: 'HEAT_STARTED' });
    expect(await db.gridPosition.count({ where: { heatId: heat.id } })).toBe(0);
  });

  it('regra "ordem de inscrição": quem se inscreveu primeiro larga na frente; sem semente', async () => {
    const { event, mx2, url } = await setup();
    await org('PUT', `/api/events/${event.id}/categories/${mx2.id}/rules`, { config: { ...MOTOCROSS_TEMPLATE, start: 'GRID_REGISTRATION_ORDER' } });
    const grid = (await org('POST', url, {})).json();
    expect(grid.generated).toMatchObject({ method: 'GRID_REGISTRATION_ORDER', seed: null });
    expect(grid.positions.map((p: { raceNumber: string }) => p.raceNumber)).toEqual(['14', '27', '88']);
  });
});

describe('grid desatualizado e "pronta" no painel', () => {
  it('pagou depois do grid: fica de fora e o grid desatualiza; gerar de novo inclui e a bateria fica pronta', async () => {
    const { event, url } = await setup();
    await org('POST', url, {});
    const dashboard = async () => (await org('GET', `/api/events/${event.id}/dashboard`)).json().upcomingHeats[0].status;
    expect(await dashboard()).toBe('READY');

    await db.registration.updateMany({ where: { raceNumber: '19' }, data: { status: 'CONFIRMED', confirmedAt: now, holdExpiresAt: null } });
    const stale = (await org('GET', url)).json();
    expect(stale).toMatchObject({ stale: true, paidCount: 4 });
    expect(stale.missing.map((m: { raceNumber: string }) => m.raceNumber)).toEqual(['19']);
    expect(await dashboard()).toBe('GRID_PENDING');

    const again = (await org('POST', url, {})).json();
    expect(again).toMatchObject({ stale: false, missing: [] });
    expect(again.positions).toHaveLength(4);
    expect(await dashboard()).toBe('READY');
  });

  it('inscrição cancelada depois do grid: continua listada como inativa e o grid desatualiza', async () => {
    const { url, r88 } = await setup();
    await org('POST', url, {});
    await db.registration.update({ where: { id: r88.id }, data: { status: 'CANCELED' } });
    const grid = (await org('GET', url)).json();
    expect(grid.stale).toBe(true);
    expect(grid.positions.find((p: { raceNumber: string }) => p.raceNumber === '88').active).toBe(false);
  });
});

describe('quando não dá para gerar', () => {
  it('categorias com regras de largada diferentes na mesma bateria: 409 explicando', async () => {
    const { event, mx2, mx1 } = await setup();
    await org('PUT', `/api/events/${event.id}/categories/${mx1.id}/rules`, { config: { ...MOTOCROSS_TEMPLATE, start: 'GRID_REGISTRATION_ORDER' } });
    const heat = (await org('POST', `/api/events/${event.id}/heats`, { name: 'Bateria junta', eventCategoryIds: [mx2.id, mx1.id] })).json();
    const url = `/api/events/${event.id}/heats/${heat.id}/grid`;
    expect((await org('GET', url)).json().methodProblem).toContain('regras de largada diferentes');
    const res = await org('POST', url, {});
    expect(res.statusCode).toBe(409);
    expect(res.json().code).toBe('GRID_RULES_CONFLICT');
  });

  it('modalidade ainda sem regras (Cross Country): 409', async () => {
    const { event } = await setup();
    const xc = await category(event.id, 'Cross Country', 'CROSS_COUNTRY');
    const heat = (await org('POST', `/api/events/${event.id}/heats`, { name: 'XC', eventCategoryIds: [xc.id] })).json();
    const res = await org('POST', `/api/events/${event.id}/heats/${heat.id}/grid`, {});
    expect(res.statusCode).toBe(409);
    expect(res.json().message).toContain('Cross Country');
  });

  it('sem pagos: 409; bateria já largou: 409; piloto e cronometrista não geram', async () => {
    const { event, heat, url } = await setup();
    const empty = (await org('POST', `/api/events/${event.id}/heats`, { name: 'Vazia', eventCategoryIds: [(await category(event.id, 'Feminino')).id] })).json();
    expect((await org('POST', `/api/events/${event.id}/heats/${empty.id}/grid`, {})).json().code).toBe('NO_PAID_ENTRIES');
    expect((await (await actingAs(app, db, 'PILOT'))('POST', url, {})).statusCode).toBe(403);
    expect((await (await actingAs(app, db, 'TIMEKEEPER'))('POST', url, {})).statusCode).toBe(403);
    await db.heat.update({ where: { id: heat.id }, data: { status: 'IN_PROGRESS' } });
    const started = await org('POST', url, {});
    expect(started.json().code).toBe('HEAT_STARTED');
    expect((await org('GET', url)).json().canGenerate).toBe(false);
  });
});
