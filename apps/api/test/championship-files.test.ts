import type { EventStatus, PrismaClient } from '@mxpro/db';
import { type ChampionshipStandingsDto, type OfficialDayRow, type OfficialSnapshot, publicDisplayName } from '@mxpro/shared';
import ExcelJS from 'exceljs';
import { buildStandingsPdfDoc } from '../src/championship/standings-pdf.ts';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { actingAs, createUser, integrationApp, resetDb, testDb } from './db-helpers.ts';

/** PDF e planilha do ranking do campeonato (fase 7, spec §7.2). Banco real; oficiais montados à mão. */

let db: PrismaClient;
let app: Awaited<ReturnType<typeof integrationApp>>;
let org: Awaited<ReturnType<typeof actingAs>>;
let officializerId: string;
let pilots = 0;
const now = new Date('2027-05-10T18:00:00Z');
const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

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
  return db.championship.create({ data: { name: 'Copa Verão', season: 2026, ...data } });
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

async function standings(championshipId: string): Promise<ChampionshipStandingsDto> {
  const res = await org('GET', `/api/championships/${championshipId}/standings`);
  expect(res.statusCode).toBe(200);
  return res.json();
}

/** Duas etapas em MX1 com descarte de 1 etapa: Ana 47 + 40, Bia 47 + 50 (descarta a etapa 1). */
async function seedTwoStages(discardCount = 1) {
  const champ = await championship({ discardCount });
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
  return champ;
}

async function readXlsx(body: Buffer): Promise<ExcelJS.Workbook> {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(body as unknown as ArrayBuffer);
  return wb;
}

describe('GET /championships/:id/standings.pdf e .xlsx', () => {
  it('PDF: 200, application/pdf e nome com o campeonato, a temporada e a etapa', async () => {
    const champ = await seedTwoStages();
    const res = await org('GET', `/api/championships/${champ.id}/standings.pdf`);
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toBe('application/pdf');
    expect(res.headers['content-disposition']).toContain('campeonato-copa-verao-2026-etapa-2.pdf');
    expect(res.rawPayload.subarray(0, 5).toString()).toBe('%PDF-');
  });

  it('PDF com categoryId filtra a categoria; id de outra categoria é 404', async () => {
    const champ = await seedTwoStages();
    const cat = (await standings(champ.id)).categories[0]!;
    const ok = await org('GET', `/api/championships/${champ.id}/standings.pdf?categoryId=${cat.categoryId}`);
    expect(ok.statusCode).toBe(200);
    const other = await org('GET', `/api/championships/${champ.id}/standings.pdf?categoryId=00000000-0000-4000-8000-000000000000`);
    expect(other.statusCode).toBe(404);
    expect(other.json().code).toBe('STANDINGS_CATEGORY_NOT_FOUND');
  });

  it('planilha: 200 com o MIME de xlsx e uma aba por categoria', async () => {
    const champ = await seedTwoStages();
    const res = await org('GET', `/api/championships/${champ.id}/standings.xlsx`);
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toBe(XLSX_MIME);
    expect(res.headers['content-disposition']).toContain('campeonato-copa-verao-2026-etapa-2.xlsx');
    const wb = await readXlsx(res.rawPayload);
    expect(wb.worksheets.map((w) => w.name)).toEqual(['MX1']);
  });

  it('a planilha bate com a tela: total e etapas de todos os pilotos, e a coluna Descartes', async () => {
    const champ = await seedTwoStages();
    const screen = (await standings(champ.id)).categories[0]!;
    const res = await org('GET', `/api/championships/${champ.id}/standings.xlsx`);
    const ws = (await readXlsx(res.rawPayload)).getWorksheet('MX1')!;
    expect(ws.getRow(1).getCell(1).value).toBe('Atualizado após a Etapa 2 — gerado em 10/05/2027 15:00');
    expect(ws.getRow(2).values).toEqual([undefined, 'POS', 'Nº', 'Piloto', 'Equipe', 'ET1', 'ET2', 'Total', 'Descartes']);
    expect(ws.rowCount).toBe(screen.rows.length + 2);
    screen.rows.forEach((r, i) => {
      const cells = ws.getRow(i + 3);
      expect(cells.getCell(1).value).toBe(r.position);
      expect(cells.getCell(2).value).toBe(r.raceNumber);
      expect(cells.getCell(3).value).toBe(r.name);
      expect(cells.getCell(4).value).toBe(r.team);
      screen.stages.forEach((s, j) => {
        expect(cells.getCell(5 + j).value).toBe(r.stages.find((c) => c.stageNumber === s.stageNumber)?.points ?? null);
      });
      expect(cells.getCell(5 + screen.stages.length).value).toBe(r.total);
      const discarded = r.stages.filter((s) => s.discarded).map((s) => `ET${s.stageNumber}`).join(', ') || null;
      expect(cells.getCell(6 + screen.stages.length).value).toBe(discarded);
    });
    // Sanidade: com descarte de 1, alguém tem etapa descartada e total menor que a soma.
    expect(screen.rows.some((r) => r.stages.some((s) => s.discarded))).toBe(true);
  });

  it('nome público INITIALS: a planilha mostra iniciais e a tela do painel continua com o nome completo', async () => {
    const champ = await seedTwoStages();
    await db.settings.create({ data: { id: 1, brandName: 'MX', primaryColor: '#cc0000', publicNameDisplay: 'INITIALS' } });
    const screen = (await standings(champ.id)).categories[0]!;
    expect(screen.rows.map((r) => r.name).sort()).toEqual(['Ana Souza', 'Bia Lima']);

    const res = await org('GET', `/api/championships/${champ.id}/standings.xlsx`);
    const ws = (await readXlsx(res.rawPayload)).getWorksheet('MX1')!;
    const names = [3, 4].map((n) => String(ws.getRow(n).getCell(3).value));
    expect(names.sort()).toEqual([publicDisplayName('Ana Souza', 'INITIALS'), publicDisplayName('Bia Lima', 'INITIALS')].sort());
    expect(names).not.toContain('Ana Souza');
    expect(names).not.toContain('Bia Lima');
  });

  it('nome de aba: categoria com nome longo é truncada em 31 caracteres', async () => {
    const champ = await championship();
    const long = await category('Categoria Master Feminino Acima de 35 Anos');
    const e1 = await event(champ.id, 1);
    await eventCategory(e1.id, long.id);
    const res = await org('GET', `/api/championships/${champ.id}/standings.xlsx`);
    const wb = await readXlsx(res.rawPayload);
    expect(wb.worksheets[0]!.name).toBe('Categoria Master Feminino Acima');
    expect(wb.worksheets[0]!.name.length).toBeLessThanOrEqual(31);
  });

  it('sem etapa realizada: PDF 200 com nome -sem-etapas; planilha também abre', async () => {
    const champ = await championship();
    const pdf = await org('GET', `/api/championships/${champ.id}/standings.pdf`);
    expect(pdf.statusCode).toBe(200);
    expect(pdf.headers['content-disposition']).toContain('campeonato-copa-verao-2026-sem-etapas.pdf');
    const xlsx = await org('GET', `/api/championships/${champ.id}/standings.xlsx`);
    expect(xlsx.statusCode).toBe(200);
    expect(xlsx.headers['content-disposition']).toContain('-sem-etapas.xlsx');
    expect((await readXlsx(xlsx.rawPayload)).worksheets).toHaveLength(1);
  });

  it('documento do PDF: descartada entre parênteses, etapa não realizada com "–", legenda e aviso sem etapas', async () => {
    const champ = await seedTwoStages();
    const e3 = await event(champ.id, 3);
    const mx1 = await db.category.findFirstOrThrow({ where: { name: 'MX1' } });
    await eventCategory(e3.id, mx1.id);
    const dto = await standings(champ.id);
    const branding = { brandName: 'MX', primaryColor: '#cc0000', logo: null, nameMode: 'FULL_NAME' as const };
    const text = JSON.stringify(buildStandingsPdfDoc(dto, branding));
    expect(text).toContain('(47)');
    expect(text).toContain('"–"');
    expect(text).toContain('( ) = etapa descartada');
    expect(text).toContain('ET3');
    expect(text).toContain('Atualizado após a Etapa 2');

    const empty = JSON.stringify(buildStandingsPdfDoc({ ...dto, updatedAfterStage: null, categories: [] }, branding));
    expect(empty).toContain('Nenhuma etapa oficializada ainda neste campeonato.');
  });

  it('PILOT recebe 403 nos dois arquivos', async () => {
    const champ = await seedTwoStages();
    const pilotCall = await actingAs(app, db, 'PILOT');
    expect((await pilotCall('GET', `/api/championships/${champ.id}/standings.pdf`)).statusCode).toBe(403);
    expect((await pilotCall('GET', `/api/championships/${champ.id}/standings.xlsx`)).statusCode).toBe(403);
  });
});
