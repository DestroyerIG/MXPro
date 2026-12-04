import type { EventStatus, PrismaClient, RegistrationStatus } from '@mxpro/db';
import type { CategoryStandingsDto, OfficialDayRow, OfficialSnapshot, PilotHistoryItemDto, PilotSummaryDto } from '@mxpro/shared';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { pilotSummary } from '../src/championship/pilot.service.ts';
import { PASSWORD, SESSION_COOKIE, actingAs, createUser, integrationApp, resetDb, testDb } from './db-helpers.ts';

/** Área do piloto (fase 7, spec §7.3): resumo, histórico e ranking do próprio piloto. Banco real; oficiais montados à mão. */

let db: PrismaClient;
let app: Awaited<ReturnType<typeof integrationApp>>;
let officializerId: string;
let pilots = 0;
const now = new Date('2026-12-03T15:00:00Z');

beforeAll(() => {
  db = testDb();
});
afterAll(async () => {
  await app?.close();
  await db.$disconnect();
});
beforeEach(async () => {
  await app?.close();
  await resetDb(db);
  app = await integrationApp(db, {}, { now: () => now });
  officializerId = (await createUser(db, { email: 'oficializa@mxpro.test', role: 'ORGANIZER' })).id;
});

// ─── Fixture ───────────────────────────────────────────────────────────────────────────────────

async function championship(name = 'Copa Verão de Motocross') {
  return db.championship.create({ data: { name, season: 2026 } });
}

async function category(name: string) {
  return db.category.create({ data: { name } });
}

async function event(
  championshipId: string | null,
  stageNumber: number | null,
  opts: { status?: EventStatus; startDate?: string; timeZone?: string; opensAt?: Date | null; closesAt?: Date | null; name?: string } = {},
) {
  const startDate = opts.startDate ?? '2026-10-10';
  return db.event.create({
    data: {
      championshipId,
      stageNumber,
      name: opts.name ?? `Etapa ${stageNumber ?? 'avulsa'}`,
      startDate: new Date(startDate),
      endDate: new Date(startDate),
      timeZone: opts.timeZone ?? 'America/Sao_Paulo',
      venue: 'Pista Terra Vermelha',
      city: 'Lages',
      state: 'SC',
      status: opts.status ?? 'PUBLISHED',
      registrationOpensAt: opts.opensAt ?? null,
      registrationClosesAt: opts.closesAt ?? null,
    },
  });
}

async function eventCategory(eventId: string, categoryId: string) {
  return db.eventCategory.create({ data: { eventId, categoryId, modality: 'MOTOCROSS', entryFeeCents: 15000 } });
}

async function pilot(name: string) {
  return createUser(db, { email: `piloto${++pilots}@mxpro.test`, role: 'PILOT', name });
}

async function register(ec: { id: string; eventId: string }, pilotId: string, raceNumber: string, status: RegistrationStatus = 'CONFIRMED') {
  return db.registration.create({
    data: { eventId: ec.eventId, eventCategoryId: ec.id, pilotId, raceNumber, bike: 'Honda CRF 250F', entryFeeCents: 15000, status, ...(status === 'CONFIRMED' ? { confirmedAt: now } : {}) },
  });
}

/** Linha do `dayStandings` com uma célula por bateria (`null` = não correu aquela bateria). */
function row(reg: { id: string; raceNumber: string }, position: number | null, heats: ({ position: number | null; points: number } | null)[]): OfficialDayRow {
  return {
    position,
    registrationId: reg.id,
    raceNumber: reg.raceNumber,
    fullName: 'Nome do snapshot',
    team: null,
    bike: 'Honda CRF 250F',
    totalPoints: heats.reduce((sum, h) => sum + (h?.points ?? 0), 0),
    heats: heats.map((h, i) => (h ? { heatId: `h${i + 1}`, status: h.position === null ? 'DSQ' : 'CLASSIFIED', position: h.position, points: h.points } : null)),
  };
}

async function seedOfficial(ec: { id: string; eventId: string; categoryId: string }, day: string, dayStandings: OfficialDayRow[], heatNames = ['Bateria 1', 'Bateria 2']) {
  const snapshot: OfficialSnapshot = {
    schemaVersion: 1,
    event: { id: ec.eventId, name: 'Etapa', timeZone: 'America/Sao_Paulo' },
    category: { eventCategoryId: ec.id, categoryId: ec.categoryId, name: 'Categoria' },
    day,
    heats: heatNames.map((name, i) => ({ heatId: `h${i + 1}`, name, startedAt: 0, flagAt: null, configVersionId: 'cfg', rows: [] })),
    dayStandings,
    corrections: [],
  };
  await db.officialResult.create({
    data: { eventId: ec.eventId, eventCategoryId: ec.id, day, revision: 1, officializedAt: now, officializedById: officializerId, eventCount: 0, snapshot: snapshot as object },
  });
}

/** Faz login como um usuário já criado e devolve uma função para chamar a API como ele. */
async function loginAs(email: string) {
  const login = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { email, password: PASSWORD } });
  const token = login.cookies.find((c) => c.name === SESSION_COOKIE)!.value;
  return (url: string) => app.inject({ method: 'GET', url, cookies: { [SESSION_COOKIE]: token } });
}

/**
 * Campeonato com 2 etapas oficializadas em MX1 (Ana e Bia) e Feminino só com a Carla.
 * Ana: na Etapa 1 venceu a B1 e foi 2ª na B2 (1ª no dia, 47); na Etapa 2 venceu a B1 e foi 5ª na B2 (2ª no dia, 41).
 * Bia: 47 + 47 = 94, líder.
 */
async function seedChampionship() {
  const champ = await championship();
  const mx1 = await category('MX1');
  const fem = await category('Feminino');
  const e1 = await event(champ.id, 1, { startDate: '2026-10-10', name: 'Etapa 1 — Lages' });
  const e2 = await event(champ.id, 2, { startDate: '2026-11-07', name: 'Etapa 2 — Curitibanos' });
  const mx1e1 = await eventCategory(e1.id, mx1.id);
  const mx1e2 = await eventCategory(e2.id, mx1.id);
  const feme1 = await eventCategory(e1.id, fem.id);
  const ana = await pilot('Ana Souza');
  const bia = await pilot('Bia Lima');
  const carla = await pilot('Carla Dias');
  const a1 = await register(mx1e1, ana.id, '14');
  const b1 = await register(mx1e1, bia.id, '22');
  const a2 = await register(mx1e2, ana.id, '14');
  const b2 = await register(mx1e2, bia.id, '22');
  const c1 = await register(feme1, carla.id, '7');
  await seedOfficial(mx1e1, '2026-10-10', [
    row(a1, 1, [{ position: 1, points: 25 }, { position: 2, points: 22 }]),
    row(b1, 2, [{ position: 2, points: 22 }, { position: 1, points: 25 }]),
  ]);
  await seedOfficial(mx1e2, '2026-11-07', [
    row(b2, 1, [{ position: 2, points: 22 }, { position: 1, points: 25 }]),
    row(a2, 2, [{ position: 1, points: 25 }, { position: 5, points: 16 }]),
  ]);
  await seedOfficial(feme1, '2026-10-10', [row(c1, 1, [{ position: 1, points: 25 }, null])]);
  return { champ, mx1, fem, e1, e2, mx1e1, mx1e2, ana, bia, carla };
}

const noEmail = (body: string) => {
  expect(body).not.toContain('email');
  expect(body).not.toContain('@mxpro.test');
};

// ─── Histórico ─────────────────────────────────────────────────────────────────────────────────

describe('GET /me/pilot/history', () => {
  it('piloto vê só os próprios dias oficiais, do mais recente ao mais antigo, com as baterias em ordem', async () => {
    const { e1, e2, mx1, ana } = await seedChampionship();
    const res = await (await loginAs(ana.email!))('/api/me/pilot/history');
    expect(res.statusCode).toBe(200);
    noEmail(res.body);
    const items: PilotHistoryItemDto[] = res.json();
    expect(items).toEqual([
      {
        eventId: e2.id,
        eventName: 'Etapa 2 — Curitibanos',
        championshipName: 'Copa Verão de Motocross',
        stageNumber: 2,
        categoryId: mx1.id,
        categoryName: 'MX1',
        day: '2026-11-07',
        position: 2,
        totalPoints: 41,
        heats: [
          { name: 'Bateria 1', status: 'CLASSIFIED', position: 1, points: 25 },
          { name: 'Bateria 2', status: 'CLASSIFIED', position: 5, points: 16 },
        ],
        officialPdfUrl: `/api/public/live/events/${e2.id}/official/${mx1.id}/2026-11-07.pdf`,
      },
      {
        eventId: e1.id,
        eventName: 'Etapa 1 — Lages',
        championshipName: 'Copa Verão de Motocross',
        stageNumber: 1,
        categoryId: mx1.id,
        categoryName: 'MX1',
        day: '2026-10-10',
        position: 1,
        totalPoints: 47,
        heats: [
          { name: 'Bateria 1', status: 'CLASSIFIED', position: 1, points: 25 },
          { name: 'Bateria 2', status: 'CLASSIFIED', position: 2, points: 22 },
        ],
        officialPdfUrl: `/api/public/live/events/${e1.id}/official/${mx1.id}/2026-10-10.pdf`,
      },
    ]);
  });

  it('bateria que o piloto não correu fica de fora; revisão reaberta não entra; mesmo dia ordena pelo nome da categoria', async () => {
    const { e1, carla } = await seedChampionship();
    const mx2 = await category('MX2');
    const mx2e1 = await eventCategory(e1.id, mx2.id);
    const reg = await register(mx2e1, carla.id, '8');
    await seedOfficial(mx2e1, '2026-10-10', [row(reg, 3, [null, { position: 3, points: 20 }])]);
    // Etapa 2 em Feminino: só uma revisão, reaberta → não é vigente.
    const fem = await db.category.findFirstOrThrow({ where: { name: 'Feminino' } });
    const e2 = await db.event.findFirstOrThrow({ where: { stageNumber: 2 } });
    const feme2 = await eventCategory(e2.id, fem.id);
    const c2 = await register(feme2, carla.id, '7');
    await seedOfficial(feme2, '2026-11-07', [row(c2, 1, [{ position: 1, points: 25 }])]);
    await db.officialResult.updateMany({ where: { eventCategoryId: feme2.id }, data: { reopenedAt: now, reopenedById: officializerId, reopenReason: 'Correção' } });

    const items: PilotHistoryItemDto[] = (await (await loginAs(carla.email!))('/api/me/pilot/history')).json();
    expect(items.map((i) => [i.categoryName, i.day])).toEqual([
      ['Feminino', '2026-10-10'],
      ['MX2', '2026-10-10'],
    ]);
    expect(items[0]!.heats).toEqual([{ name: 'Bateria 1', status: 'CLASSIFIED', position: 1, points: 25 }]);
    expect(items[1]!.heats).toEqual([{ name: 'Bateria 2', status: 'CLASSIFIED', position: 3, points: 20 }]);
  });

  it('piloto sem resultado oficial: lista vazia', async () => {
    await seedChampionship();
    const dani = await pilot('Dani Rocha');
    const res = await (await loginAs(dani.email!))('/api/me/pilot/history');
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual([]);
  });
});

// ─── Resumo ────────────────────────────────────────────────────────────────────────────────────

describe('GET /me/pilot/summary', () => {
  it('conta etapas, vitórias de bateria, pódios, melhor dia e a posição no campeonato', async () => {
    const { champ, mx1, ana } = await seedChampionship();
    const res = await (await loginAs(ana.email!))('/api/me/pilot/summary');
    expect(res.statusCode).toBe(200);
    noEmail(res.body);
    const body: PilotSummaryDto = res.json();
    expect(body).toMatchObject({ stagesRaced: 2, heatWins: 2, podiums: 3, bestDayPosition: 1 });
    // Ana 88 (47 + 41) × Bia 94 (47 + 47).
    expect(body.championships).toEqual([
      { championshipId: champ.id, championshipName: 'Copa Verão de Motocross', season: 2026, categoryId: mx1.id, categoryName: 'MX1', position: 2, total: 88 },
    ]);
  });

  it('inscrito numa etapa que conta, sem resultado oficial: aparece no resumo com position null e total 0', async () => {
    const { champ, mx1 } = await seedChampionship();
    const e3 = await event(champ.id, 3, { startDate: '2026-12-13' });
    const dani = await pilot('Dani Rocha');
    await register(await eventCategory(e3.id, mx1.id), dani.id, '31');

    const body: PilotSummaryDto = (await (await loginAs(dani.email!))('/api/me/pilot/summary')).json();
    expect(body.championships).toEqual([
      { championshipId: champ.id, championshipName: 'Copa Verão de Motocross', season: 2026, categoryId: mx1.id, categoryName: 'MX1', position: null, total: 0 },
    ]);
  });

  it('piloto novo: zeros, sem campeonatos e sem próxima etapa', async () => {
    const dani = await pilot('Dani Rocha');
    const body: PilotSummaryDto = (await (await loginAs(dani.email!))('/api/me/pilot/summary')).json();
    expect(body).toEqual({ stagesRaced: 0, heatWins: 0, podiums: 0, bestDayPosition: null, championships: [], nextStage: null });
  });
});

// ─── Próxima etapa ─────────────────────────────────────────────────────────────────────────────

describe('próxima etapa (nextStage)', () => {
  it('no próprio dia do evento, no fuso do evento, ainda é a próxima; no dia seguinte, não', async () => {
    const champ = await championship();
    const mx1 = await category('MX1');
    const e3 = await event(champ.id, 3, { startDate: '2026-12-13', name: 'Etapa 3' });
    const e4 = await event(champ.id, 4, {
      startDate: '2026-12-20',
      name: 'Etapa 4',
      opensAt: new Date('2026-12-01T00:00:00Z'),
      closesAt: new Date('2026-12-19T00:00:00Z'),
    });
    const ana = await pilot('Ana Souza');
    const reg = await register(await eventCategory(e3.id, mx1.id), ana.id, '14');
    await eventCategory(e4.id, mx1.id);

    // 02:30Z = 23:30 do dia 13 em São Paulo.
    const onTheDay = await pilotSummary(db, ana.id, new Date('2026-12-14T02:30:00Z'));
    expect(onTheDay.nextStage).toEqual({
      eventId: e3.id,
      name: 'Etapa 3',
      championshipName: 'Copa Verão de Motocross',
      stageNumber: 3,
      startDate: '2026-12-13',
      venue: 'Pista Terra Vermelha',
      city: 'Lages',
      state: 'SC',
      registrationOpen: false,
      registrationId: reg.id,
    });

    // 04:00Z = 01:00 do dia 14 em São Paulo: a Etapa 3 já foi.
    const dayAfter = await pilotSummary(db, ana.id, new Date('2026-12-14T04:00:00Z'));
    expect(dayAfter.nextStage).toMatchObject({ eventId: e4.id, registrationOpen: true, registrationId: null });
  });

  it('inscrição cancelada não conta como inscrito no evento', async () => {
    const champ = await championship();
    const mx1 = await category('MX1');
    const e3 = await event(champ.id, 3, { startDate: '2026-12-13' });
    const ec = await eventCategory(e3.id, mx1.id);
    const ana = await pilot('Ana Souza');
    await register(ec, ana.id, '14', 'CANCELED');
    await register(await eventCategory((await event(champ.id, 1, { startDate: '2026-10-10' })).id, mx1.id), ana.id, '14');

    const { nextStage } = await pilotSummary(db, ana.id, now);
    expect(nextStage).toMatchObject({ eventId: e3.id, registrationId: null });
  });

  it('rascunho, cancelado e evento de outro campeonato não são a próxima etapa do campeonato do piloto', async () => {
    const champ = await championship();
    const other = await championship('Copa Inverno');
    const mx1 = await category('MX1');
    const ana = await pilot('Ana Souza');
    await register(await eventCategory((await event(champ.id, 1, { startDate: '2026-10-10' })).id, mx1.id), ana.id, '14');
    await event(champ.id, 2, { startDate: '2026-12-05', status: 'DRAFT' });
    await event(champ.id, 3, { startDate: '2026-12-06', status: 'CANCELED' });
    await event(other.id, 1, { startDate: '2026-12-07' });
    const e4 = await event(champ.id, 4, { startDate: '2026-12-20' });

    expect((await pilotSummary(db, ana.id, now)).nextStage).toMatchObject({ eventId: e4.id });
  });

  it('sem campeonato: o próximo evento publicado com inscrições abertas; sem nenhum, null', async () => {
    const dani = await pilot('Dani Rocha');
    const open = { opensAt: new Date('2026-11-01T00:00:00Z'), closesAt: new Date('2026-12-30T00:00:00Z') };
    expect((await pilotSummary(db, dani.id, now)).nextStage).toBeNull();

    await event(null, null, { startDate: '2026-12-06', name: 'Fechado' }); // sem janela de inscrição
    await event(null, null, { startDate: '2026-12-07', name: 'Rascunho', status: 'DRAFT', ...open });
    await event(null, null, { startDate: '2026-12-01', name: 'Passado', ...open });
    const early = await event(null, null, { startDate: '2026-12-08', name: 'Encerrado antes', ...open });
    await db.event.update({ where: { id: early.id }, data: { registrationClosedEarly: true } });
    expect((await pilotSummary(db, dani.id, now)).nextStage).toBeNull();

    const avulso = await event(null, null, { startDate: '2026-12-12', name: 'Treino aberto', ...open });
    await event(null, null, { startDate: '2026-12-19', name: 'Depois', ...open });
    expect((await pilotSummary(db, dani.id, now)).nextStage).toMatchObject({
      eventId: avulso.id,
      name: 'Treino aberto',
      championshipName: null,
      stageNumber: null,
      registrationOpen: true,
      registrationId: null,
    });
  });
});

// ─── Ranking do próprio piloto ─────────────────────────────────────────────────────────────────

describe('GET /me/championships/:id/standings', () => {
  it('ranking da categoria do piloto: isMe na linha dele, sem pilotId e com nome público', async () => {
    const { champ, mx1, ana } = await seedChampionship();
    await db.settings.create({ data: { id: 1, brandName: 'MX', primaryColor: '#cc0000', publicNameDisplay: 'INITIALS' } });
    const res = await (await loginAs(ana.email!))(`/api/me/championships/${champ.id}/standings?categoryId=${mx1.id}`);
    expect(res.statusCode).toBe(200);
    noEmail(res.body);
    expect(res.body).not.toContain('pilotId');
    const body: CategoryStandingsDto = res.json();
    expect(body.categoryId).toBe(mx1.id);
    expect(body.stages.map((s) => [s.stageNumber, s.held])).toEqual([
      [1, true],
      [2, true],
    ]);
    expect(body.rows.map((r) => [r.position, r.name, r.total, r.isMe])).toEqual([
      [1, 'B. L.', 94, undefined],
      [2, 'A. S.', 88, true],
    ]);
  });

  it('inscrito (confirmado) numa etapa ainda sem oficial pode ver o ranking; não tem linha nem isMe', async () => {
    const { champ, mx1 } = await seedChampionship();
    const e3 = await event(champ.id, 3, { startDate: '2026-12-13' });
    const dani = await pilot('Dani Rocha');
    await register(await eventCategory(e3.id, mx1.id), dani.id, '31');

    const res = await (await loginAs(dani.email!))(`/api/me/championships/${champ.id}/standings?categoryId=${mx1.id}`);
    expect(res.statusCode).toBe(200);
    const body: CategoryStandingsDto = res.json();
    expect(body.rows).toHaveLength(2);
    expect(body.rows.some((r) => 'isMe' in r)).toBe(false);
    expect(body.stages.map((s) => [s.stageNumber, s.held])).toEqual([
      [1, true],
      [2, true],
      [3, false],
    ]);
  });

  it('piloto que já pontuou vê o ranking mesmo sem inscrição ativa agora', async () => {
    const { champ, mx1, ana } = await seedChampionship();
    await db.registration.updateMany({ where: { pilotId: ana.id }, data: { status: 'CANCELED' } });
    const res = await (await loginAs(ana.email!))(`/api/me/championships/${champ.id}/standings?categoryId=${mx1.id}`);
    expect(res.statusCode).toBe(200);
    expect((res.json() as CategoryStandingsDto).rows.find((r) => r.isMe)).toMatchObject({ total: 88 });
  });

  it('categoria ou campeonato que o piloto não disputa: 404 NOT_IN_CHAMPIONSHIP, sem vazar se existe', async () => {
    const { champ, mx1, fem, ana } = await seedChampionship();
    const other = await championship('Copa Inverno');
    const mx2 = await category('MX2');
    // Inscrição cancelada em MX2 (sem linha no ranking) não dá acesso.
    const e3 = await event(champ.id, 3, { startDate: '2026-12-13' });
    await register(await eventCategory(e3.id, mx2.id), ana.id, '14', 'CANCELED');
    // Inscrição ativa em evento avulso não dá acesso ao campeonato.
    const avulso = await event(null, null, { startDate: '2026-12-13' });
    const fem2 = await eventCategory(avulso.id, fem.id);
    await register(fem2, ana.id, '14');

    const get = await loginAs(ana.email!);
    const unknown = '0190a3c4-0000-7000-8000-000000000000';
    for (const url of [
      `/api/me/championships/${champ.id}/standings?categoryId=${fem.id}`, // categoria alheia
      `/api/me/championships/${champ.id}/standings?categoryId=${mx2.id}`, // só inscrição cancelada
      `/api/me/championships/${champ.id}/standings?categoryId=${unknown}`, // categoria inexistente
      `/api/me/championships/${other.id}/standings?categoryId=${mx1.id}`, // campeonato que não disputa
      `/api/me/championships/${unknown}/standings?categoryId=${mx1.id}`, // campeonato inexistente
      `/api/me/championships/nao-e-uuid/standings?categoryId=${mx1.id}`,
    ]) {
      const res = await get(url);
      expect(res.statusCode, url).toBe(404);
      expect(res.json(), url).toEqual({ code: 'NOT_IN_CHAMPIONSHIP', message: 'Você não disputa esta categoria neste campeonato.' });
    }
  });

  it('categoryId é obrigatório e precisa ser um uuid', async () => {
    const { champ, ana } = await seedChampionship();
    const get = await loginAs(ana.email!);
    for (const query of ['', '?categoryId=abc']) {
      const res = await get(`/api/me/championships/${champ.id}/standings${query}`);
      expect(res.statusCode).toBe(400);
      expect(res.json()).toMatchObject({ code: 'VALIDATION_ERROR' });
    }
  });
});

// ─── Permissão ─────────────────────────────────────────────────────────────────────────────────

describe('permissão', () => {
  it('só PILOT: equipe recebe 403 e sem login 401', async () => {
    const { champ, mx1 } = await seedChampionship();
    const urls = ['/api/me/pilot/summary', '/api/me/pilot/history', `/api/me/championships/${champ.id}/standings?categoryId=${mx1.id}`];
    for (const role of ['ORGANIZER', 'SECRETARY', 'TIMEKEEPER'] as const) {
      const as = await actingAs(app, db, role);
      for (const url of urls) expect((await as('GET', url)).statusCode, `${role} ${url}`).toBe(403);
    }
    for (const url of urls) expect((await app.inject({ method: 'GET', url })).statusCode, url).toBe(401);
  });
});
