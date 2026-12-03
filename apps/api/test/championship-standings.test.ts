import type { EventStatus, PrismaClient } from '@mxpro/db';
import { computeChampionshipStandings } from '@mxpro/rules-engine';
import type { ChampionshipStandingsDto, OfficialDayRow, OfficialSnapshot } from '@mxpro/shared';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { actingAs, createUser, integrationApp, resetDb, testDb } from './db-helpers.ts';

/** Ranking do campeonato para a equipe (fase 7, spec §5.1 e §7.2). Banco real; oficiais montados à mão. */

let db: PrismaClient;
let app: Awaited<ReturnType<typeof integrationApp>>;
let org: Awaited<ReturnType<typeof actingAs>>;
let officializerId: string;
let pilots = 0;
const now = new Date('2027-05-10T18:00:00Z');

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
  org = await actingAs(app, db, 'ORGANIZER');
  officializerId = (await db.user.findFirstOrThrow({ where: { role: 'ORGANIZER' } })).id;
});

// ─── Fixture ───────────────────────────────────────────────────────────────────────────────────

async function championship(data: { discardCount?: number } = {}) {
  return db.championship.create({ data: { name: 'Copa Verão de Motocross', season: 2027, ...data } });
}

async function category(name: string) {
  return db.category.create({ data: { name } });
}

async function event(championshipId: string | null, stageNumber: number | null, opts: { status?: EventStatus; name?: string } = {}) {
  return db.event.create({
    data: {
      championshipId,
      stageNumber,
      name: opts.name ?? `Etapa ${stageNumber ?? 'avulsa'}`,
      startDate: new Date('2027-03-13'),
      endDate: new Date('2027-03-14'),
      venue: 'Pista Terra Vermelha',
      city: 'Lages',
      state: 'SC',
      status: opts.status ?? 'PUBLISHED',
    },
  });
}

async function eventCategory(eventId: string, categoryId: string) {
  return db.eventCategory.create({ data: { eventId, categoryId, modality: 'MOTOCROSS', entryFeeCents: 15000 } });
}

async function pilot(name: string) {
  return createUser(db, { email: `piloto${++pilots}@mxpro.test`, role: 'PILOT', name });
}

async function register(ec: { id: string; eventId: string }, pilotId: string, raceNumber: string, team: string | null = null) {
  return db.registration.create({
    data: { eventId: ec.eventId, eventCategoryId: ec.id, pilotId, raceNumber, team, bike: 'Honda CRF 250F', entryFeeCents: 15000, status: 'CONFIRMED', confirmedAt: now },
  });
}

/** Linha do `dayStandings`: só o que o ranking lê (pontos e posições), o resto é enfeite. */
function row(reg: { id: string; raceNumber: string }, totalPoints: number, positions: (number | null)[]): OfficialDayRow {
  return {
    position: null,
    registrationId: reg.id,
    raceNumber: reg.raceNumber,
    fullName: 'Nome do snapshot',
    team: null,
    bike: 'Honda CRF 250F',
    totalPoints,
    heats: positions.map((position, i) => ({ heatId: `h${i + 1}`, status: position === null ? 'DSQ' : 'CLASSIFIED', position, points: 0 })),
  };
}

async function seedOfficial(
  ec: { id: string; eventId: string; categoryId: string },
  opts: { day?: string; revision?: number; reopenedAt?: Date; dayStandings: OfficialDayRow[] },
) {
  const day = opts.day ?? '2027-03-13';
  const snapshot: OfficialSnapshot = {
    schemaVersion: 1,
    event: { id: ec.eventId, name: 'Etapa', timeZone: 'America/Sao_Paulo' },
    category: { eventCategoryId: ec.id, categoryId: ec.categoryId, name: 'Categoria' },
    day,
    heats: [],
    dayStandings: opts.dayStandings,
    corrections: [],
  };
  await db.officialResult.create({
    data: {
      eventId: ec.eventId,
      eventCategoryId: ec.id,
      day,
      revision: opts.revision ?? 1,
      officializedAt: now,
      officializedById: officializerId,
      eventCount: 0,
      snapshot: snapshot as object,
      ...(opts.reopenedAt ? { reopenedAt: opts.reopenedAt, reopenedById: officializerId, reopenReason: 'Correção de tempo' } : {}),
    },
  });
}

async function standings(championshipId: string, query = ''): Promise<ChampionshipStandingsDto> {
  const res = await org('GET', `/api/championships/${championshipId}/standings${query}`);
  expect(res.statusCode).toBe(200);
  return res.json();
}

// ─── Casos ─────────────────────────────────────────────────────────────────────────────────────

describe('GET /championships/:id/standings', () => {
  it('duas etapas: soma os pontos e as posições batem com o motor', async () => {
    const champ = await championship();
    const mx1 = await category('MX1');
    const e1 = await event(champ.id, 1);
    const e2 = await event(champ.id, 2);
    const ec1 = await eventCategory(e1.id, mx1.id);
    const ec2 = await eventCategory(e2.id, mx1.id);
    const ana = await pilot('Ana Souza');
    const bia = await pilot('Bia Lima');
    const a1 = await register(ec1, ana.id, '14', 'Equipe Serra');
    const b1 = await register(ec1, bia.id, '22');
    const a2 = await register(ec2, ana.id, '14', 'Equipe Serra');
    const b2 = await register(ec2, bia.id, '22');
    await seedOfficial(ec1, { dayStandings: [row(a1, 47, [1, 2]), row(b1, 47, [2, 1])] });
    await seedOfficial(ec2, { dayStandings: [row(a2, 40, [2, 2]), row(b2, 50, [1, 1])] });

    const body = await standings(champ.id);
    expect(body.updatedAfterStage).toBe(2);
    expect(body.computedAt).toBe(now.getTime());
    expect(body.championship.id).toBe(champ.id);
    expect(body.categories).toHaveLength(1);
    const cat = body.categories[0]!;
    expect(cat.categoryName).toBe('MX1');
    expect(cat.stages.map((s) => [s.stageNumber, s.eventId, s.held])).toEqual([
      [1, e1.id, true],
      [2, e2.id, true],
    ]);

    const engine = computeChampionshipStandings({ discardCount: 0, tiebreak: 'COUNTBACK' }, [
      { stageNumber: 1, pilots: [{ pilotId: ana.id, points: 47, heatPositions: [1, 2] }, { pilotId: bia.id, points: 47, heatPositions: [2, 1] }] },
      { stageNumber: 2, pilots: [{ pilotId: ana.id, points: 40, heatPositions: [2, 2] }, { pilotId: bia.id, points: 50, heatPositions: [1, 1] }] },
    ]);
    expect(cat.rows.map((r) => [r.pilotId, r.position, r.total, r.wins, r.podiums])).toEqual(
      engine.map((r) => [r.pilotId, r.position, r.total, r.wins, r.podiums]),
    );
    expect(cat.rows[0]).toMatchObject({ pilotId: bia.id, position: 1, total: 97, raceNumber: '22', name: 'Bia Lima', team: null });
    expect(cat.rows[1]).toMatchObject({ pilotId: ana.id, position: 2, total: 87, raceNumber: '14', name: 'Ana Souza', team: 'Equipe Serra' });
    expect(cat.rows[1]!.stages).toEqual([
      { stageNumber: 1, points: 47, discarded: false },
      { stageNumber: 2, points: 40, discarded: false },
    ]);
  });

  it('evento de 2 dias: os pontos dos dois dias somam na mesma etapa', async () => {
    const champ = await championship();
    const mx1 = await category('MX1');
    const ec = await eventCategory((await event(champ.id, 1)).id, mx1.id);
    const ana = await pilot('Ana Souza');
    const reg = await register(ec, ana.id, '14');
    await seedOfficial(ec, { day: '2027-03-13', dayStandings: [row(reg, 25, [1])] });
    await seedOfficial(ec, { day: '2027-03-14', dayStandings: [row(reg, 22, [2])] });

    const [r] = (await standings(champ.id)).categories[0]!.rows;
    expect(r).toMatchObject({ total: 47, wins: 1, podiums: 2, stages: [{ stageNumber: 1, points: 47, discarded: false }] });
  });

  it('reabertura: usa a revisão vigente; etapa só com revisão reaberta não é realizada', async () => {
    const champ = await championship();
    const mx1 = await category('MX1');
    const ec1 = await eventCategory((await event(champ.id, 1)).id, mx1.id);
    const ec2 = await eventCategory((await event(champ.id, 2)).id, mx1.id);
    const ana = await pilot('Ana Souza');
    const r1 = await register(ec1, ana.id, '14');
    const r2 = await register(ec2, ana.id, '14');
    await seedOfficial(ec1, { revision: 1, reopenedAt: now, dayStandings: [row(r1, 10, [5])] });
    await seedOfficial(ec1, { revision: 2, dayStandings: [row(r1, 25, [1])] });
    await seedOfficial(ec2, { revision: 1, reopenedAt: now, dayStandings: [row(r2, 22, [2])] });

    const body = await standings(champ.id);
    expect(body.updatedAfterStage).toBe(1);
    const cat = body.categories[0]!;
    expect(cat.stages.map((s) => [s.stageNumber, s.held])).toEqual([
      [1, true],
      [2, false],
    ]);
    expect(cat.rows).toHaveLength(1);
    expect(cat.rows[0]).toMatchObject({ total: 25, stages: [{ stageNumber: 1, points: 25, discarded: false }] });
  });

  it('nº de largada diferente entre etapas: uma linha só, com o nº mais recente', async () => {
    const champ = await championship();
    const mx1 = await category('MX1');
    const ec1 = await eventCategory((await event(champ.id, 1)).id, mx1.id);
    const ec2 = await eventCategory((await event(champ.id, 2)).id, mx1.id);
    const ana = await pilot('Ana Souza');
    const r1 = await register(ec1, ana.id, '27', 'Equipe Antiga');
    const r2 = await register(ec2, ana.id, '07', 'Equipe Nova');
    await seedOfficial(ec1, { dayStandings: [row(r1, 25, [1])] });
    await seedOfficial(ec2, { dayStandings: [row(r2, 22, [2])] });

    const rows = (await standings(champ.id)).categories[0]!.rows;
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ pilotId: ana.id, raceNumber: '07', team: 'Equipe Nova', total: 47 });
  });

  it('eventos que não contam (cancelado, rascunho, avulso) ficam de fora; etapa sem oficial aparece como não realizada', async () => {
    const champ = await championship();
    const mx1 = await category('MX1');
    const ana = await pilot('Ana Souza');
    const ec1 = await eventCategory((await event(champ.id, 1)).id, mx1.id);
    await seedOfficial(ec1, { dayStandings: [row(await register(ec1, ana.id, '14'), 25, [1])] });
    // Etapa 2 conta, mas a categoria ainda não tem oficial nela.
    const e2 = await event(champ.id, 2, { name: 'Etapa 2 — Lages' });
    await eventCategory(e2.id, mx1.id);
    for (const [stage, status] of [
      [3, 'CANCELED'],
      [4, 'DRAFT'],
      [null, 'PUBLISHED'],
    ] as const) {
      const ec = await eventCategory((await event(champ.id, stage, { status })).id, mx1.id);
      await seedOfficial(ec, { dayStandings: [row(await register(ec, ana.id, '14'), 50, [1])] });
    }
    // Evento de outro campeonato também fica de fora.
    const other = await db.championship.create({ data: { name: 'Outro', season: 2027 } });
    const ecOther = await eventCategory((await event(other.id, 9)).id, mx1.id);
    await seedOfficial(ecOther, { dayStandings: [row(await register(ecOther, ana.id, '14'), 50, [1])] });

    const body = await standings(champ.id);
    expect(body.updatedAfterStage).toBe(1);
    const cat = body.categories[0]!;
    expect(cat.stages).toEqual([
      { stageNumber: 1, eventId: ec1.eventId, eventName: 'Etapa 1', held: true },
      { stageNumber: 2, eventId: e2.id, eventName: 'Etapa 2 — Lages', held: false },
    ]);
    expect(cat.rows).toHaveLength(1);
    expect(cat.rows[0]).toMatchObject({ total: 25, stages: [{ stageNumber: 1, points: 25, discarded: false }] });
  });

  it('duas categorias: o piloto tem uma linha em cada, e as categorias vêm em ordem de nome', async () => {
    const champ = await championship();
    const mx1 = await category('MX1');
    const master = await category('Master 35+');
    const ev = await event(champ.id, 1);
    const ecMx1 = await eventCategory(ev.id, mx1.id);
    const ecMaster = await eventCategory(ev.id, master.id);
    const ana = await pilot('Ana Souza');
    await seedOfficial(ecMx1, { dayStandings: [row(await register(ecMx1, ana.id, '14'), 25, [1])] });
    await seedOfficial(ecMaster, { dayStandings: [row(await register(ecMaster, ana.id, '41'), 22, [2])] });

    const body = await standings(champ.id);
    expect(body.categories.map((c) => c.categoryName)).toEqual(['Master 35+', 'MX1']);
    expect(body.categories.map((c) => c.rows.map((r) => [r.pilotId, r.raceNumber, r.total]))).toEqual([
      [[ana.id, '41', 22]],
      [[ana.id, '14', 25]],
    ]);

    const only = await standings(champ.id, `?categoryId=${mx1.id}`);
    expect(only.categories.map((c) => c.categoryId)).toEqual([mx1.id]);
  });

  it('empate persistente divide a posição e ordena por nº de largada (numérico) e nome', async () => {
    const champ = await championship();
    const mx1 = await category('MX1');
    const ec = await eventCategory((await event(champ.id, 1)).id, mx1.id);
    const carlos = await pilot('Carlos Dias');
    const bruno = await pilot('Bruno Costa');
    const alice = await pilot('Alice Prado');
    const rc = await register(ec, carlos.id, '10');
    const rb = await register(ec, bruno.id, '9');
    const ra = await register(ec, alice.id, '09');
    await seedOfficial(ec, { dayStandings: [row(rc, 20, [3]), row(rb, 20, [3]), row(ra, 20, [3])] });

    const rows = (await standings(champ.id)).categories[0]!.rows;
    expect(rows.map((r) => [r.position, r.raceNumber, r.name])).toEqual([
      [1, '09', 'Alice Prado'],
      [1, '9', 'Bruno Costa'],
      [1, '10', 'Carlos Dias'],
    ]);
  });

  it('campeonato sem etapas realizadas: categorias sem linhas e updatedAfterStage nulo', async () => {
    const champ = await championship();
    const mx1 = await category('MX1');
    await eventCategory((await event(champ.id, 1)).id, mx1.id);

    const body = await standings(champ.id);
    expect(body.updatedAfterStage).toBeNull();
    expect(body.categories).toEqual([
      { categoryId: mx1.id, categoryName: 'MX1', stages: [expect.objectContaining({ stageNumber: 1, held: false })], rows: [] },
    ]);
  });

  it('resposta traz nome completo e pilotId, sem e-mail', async () => {
    const champ = await championship();
    const mx1 = await category('MX1');
    const ec = await eventCategory((await event(champ.id, 1)).id, mx1.id);
    const ana = await pilot('Ana Maria de Souza');
    await seedOfficial(ec, { dayStandings: [row(await register(ec, ana.id, '14'), 25, [1])] });

    const res = await org('GET', `/api/championships/${champ.id}/standings`);
    const body = res.json() as ChampionshipStandingsDto;
    expect(body.categories[0]!.rows[0]).toMatchObject({ pilotId: ana.id, name: 'Ana Maria de Souza' });
    expect(res.body).not.toContain('@');
  });

  it('categoria fora do campeonato → 404 STANDINGS_CATEGORY_NOT_FOUND; campeonato inexistente → 404', async () => {
    const champ = await championship();
    const mx1 = await category('MX1');
    const solta = await category('65cc');
    await eventCategory((await event(champ.id, 1)).id, mx1.id);

    for (const categoryId of [solta.id, 'nao-e-uuid']) {
      const res = await org('GET', `/api/championships/${champ.id}/standings?categoryId=${categoryId}`);
      expect(res.statusCode).toBe(404);
      expect(res.json()).toMatchObject({ code: 'STANDINGS_CATEGORY_NOT_FOUND', message: 'Categoria não encontrada neste campeonato.' });
    }
    const missing = await org('GET', '/api/championships/019a8f00-0000-7000-8000-000000000999/standings');
    expect(missing.statusCode).toBe(404);
    expect(missing.json()).toMatchObject({ code: 'CHAMPIONSHIP_NOT_FOUND' });
  });

  it('permissão: PILOT → 403; SECRETARY → 200', async () => {
    const champ = await championship();
    const pilotApi = await actingAs(app, db, 'PILOT');
    const secretary = await actingAs(app, db, 'SECRETARY');
    expect((await pilotApi('GET', `/api/championships/${champ.id}/standings`)).statusCode).toBe(403);
    expect((await secretary('GET', `/api/championships/${champ.id}/standings`)).statusCode).toBe(200);
  });
});
