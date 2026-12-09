import type { PrismaClient } from '@mxpro/db';
import { ENDURO_TEMPLATE, computeEnduroDay } from '@mxpro/rules-engine';
import type { CategoryDaySummaryDto, ChampionshipStandingsDto, EnduroGridDto, EnduroOfficialSnapshot, LiveDayDto, OfficialSnapshot, PilotHistoryItemDto, PilotSummaryDto } from '@mxpro/shared';
import ExcelJS from 'exceljs';
import { buildEnduroPdfDoc } from '../src/results/official-pdf.ts';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { PASSWORD, SESSION_COOKIE, actingAs, createUser, integrationApp, resetDb, testDb } from './db-helpers.ts';

/** Resultado oficial do Enduro: snapshot, PDF/planilha, ranking, área do piloto e rotas públicas. Banco real. */

let db: PrismaClient;
let app: Awaited<ReturnType<typeof integrationApp>>;
let org: Awaited<ReturnType<typeof actingAs>>;
let pilots = 0;
const now = new Date('2027-05-10T18:00:00Z');
const DAY = '2027-03-13';
const [ES1, ES2, ES3] = ENDURO_TEMPLATE.specials.map((s) => s.key) as [string, string, string];
const MOTIVO = 'Cronometrista digitou errado';
const CH1 = 'ch_aaaaaaa1';
const CH2 = 'ch_bbbbbbb2';
const CONFIG_CH = {
  ...ENDURO_TEMPLATE,
  controls: [
    { key: CH1, name: 'CH1', idealOffsetMinutes: 60 },
    { key: CH2, name: 'CH2', idealOffsetMinutes: 120 },
  ],
  chPenalty: { latePerMinuteMs: 30_000, earlyPerMinuteMs: 60_000, toleranceMinutes: 1, maxLateMinutes: 30 },
};
const hm = (h: number, m: number) => (h * 60 + m) * 60_000;
const PDF_REVISION = { revision: 1, officializedAt: now.getTime(), reopened: false, supersededBy: null };
const PDF_BRANDING = { brandName: 'MXPro', primaryColor: '#111111', logo: null, nameMode: 'FULL_NAME' } as const;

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
  pilots = 0;
});

// ─── Fixture ───────────────────────────────────────────────────────────────────────────────────

const newPilot = (name: string) => createUser(db, { email: `piloto${++pilots}@mxpro.test`, role: 'PILOT', name });

/** Campeonato com a categoria Enduro Pro do catálogo; cada etapa cria o evento, as regras e as inscrições. */
async function world() {
  const championship = await db.championship.create({ data: { name: 'Copa Verão de Enduro', season: 2027 } });
  const category = await db.category.create({ data: { name: 'Enduro Pro' } });
  return { championship, category };
}
type World = Awaited<ReturnType<typeof world>>;

async function stage(w: World, stageNumber: number, regs: { pilot: { id: string }; raceNumber: string; team?: string }[], opts: { championship?: boolean; config?: object } = {}) {
  const event = await db.event.create({
    data: {
      championshipId: opts.championship === false ? null : w.championship.id,
      stageNumber: opts.championship === false ? null : stageNumber,
      name: `Etapa ${stageNumber}`,
      startDate: new Date(DAY),
      endDate: new Date(DAY),
      venue: 'Trilha',
      city: 'Lages',
      state: 'SC',
      status: 'PUBLISHED',
    },
  });
  const ec = await db.eventCategory.create({ data: { eventId: event.id, categoryId: w.category.id, modality: 'ENDURO', entryFeeCents: 15000 } });
  const put = await org('PUT', `/api/events/${event.id}/categories/${ec.id}/rules`, { config: opts.config ?? ENDURO_TEMPLATE });
  expect(put.statusCode).toBeLessThan(300);
  const registrations = await Promise.all(
    regs.map((r) =>
      db.registration.create({
        data: { eventId: event.id, eventCategoryId: ec.id, pilotId: r.pilot.id, raceNumber: r.raceNumber, team: r.team ?? null, bike: 'KTM 300', entryFeeCents: 15000, status: 'CONFIRMED', confirmedAt: now },
      }),
    ),
  );
  const url = (suffix = '') => `/api/events/${event.id}/results/${ec.id}/${DAY}${suffix}`;
  /** Digita os tempos pela ordem de chegada: o 1º da lista é o mais rápido (3 especiais iguais). */
  const times = async (order: string[], reason?: string) => {
    const body = {
      times: order.flatMap((regId, i) => [ES1, ES2, ES3].map((k) => ({ registrationId: regId, specialKey: k, timeMs: 60_000 + (i + 1) * 1000, ...(reason ? { reason } : {}) }))),
    };
    return org('POST', `/api/events/${event.id}/enduro/${ec.id}/${DAY}/times`, body);
  };
  const officialize = () => org('POST', url('/officialize'));
  const post = (body: object) => org('POST', `/api/events/${event.id}/enduro/${ec.id}/${DAY}/times`, body);
  const startGrid = async () =>
    expect((await org('POST', `/api/events/${event.id}/enduro/${ec.id}/${DAY}/grid`, { method: 'RACE_NUMBER', firstStart: '08:00', intervalSeconds: 30, ridersPerSlot: 1 })).statusCode).toBe(200);
  const snapshotOf = async (revision = 1) => (await db.officialResult.findFirstOrThrow({ where: { eventCategoryId: ec.id, day: DAY, revision } })).snapshot as unknown as EnduroOfficialSnapshot;
  return { event, ec, registrations, times, officialize, snapshotOf, post, startGrid };
}

const standings = async (championshipId: string): Promise<ChampionshipStandingsDto> => (await org('GET', `/api/championships/${championshipId}/standings`)).json();
async function loginAs(email: string) {
  const login = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { email, password: PASSWORD } });
  const token = login.cookies.find((c) => c.name === SESSION_COOKIE)!.value;
  return (url: string) => app.inject({ method: 'GET', url, cookies: { [SESSION_COOKIE]: token } });
}

// ─── Oficializar ───────────────────────────────────────────────────────────────────────────────

describe('oficializar o dia de Enduro', () => {
  it('201, snapshot ENDURO igual ao computeEnduroDay e uma célula sintética por piloto', async () => {
    const w = await world();
    const [a, b, c, d] = [await newPilot('Ana Souza'), await newPilot('Bruno Lima'), await newPilot('Caio Mendes'), await newPilot('Dani Reis')];
    const s = await stage(w, 1, [{ pilot: a, raceNumber: '1' }, { pilot: b, raceNumber: '2' }, { pilot: c, raceNumber: '3' }, { pilot: d, raceNumber: '4' }]);
    const [ra, rb, rc, rd] = s.registrations as [(typeof s.registrations)[number], (typeof s.registrations)[number], (typeof s.registrations)[number], (typeof s.registrations)[number]];
    await s.times([rb.id, ra.id]); // Caio só com a ES1; Dani sem tempo nenhum
    await org('POST', `/api/events/${s.event.id}/enduro/${s.ec.id}/${DAY}/times`, { times: [{ registrationId: rc.id, specialKey: ES1, timeMs: 70_000 }] });

    const res = await s.officialize();
    expect(res.statusCode).toBe(201);
    expect(res.json()).toMatchObject({ revision: 1, reopenedAt: null });

    const snap = await s.snapshotOf();
    expect(snap).toMatchObject({ schemaVersion: 1, kind: 'ENDURO', day: DAY, category: { name: 'Enduro Pro' }, specials: [{ key: ES1, name: 'ES1' }, { key: ES2, name: 'ES2' }, { key: ES3, name: 'ES3' }], corrections: [] });
    const expected = computeEnduroDay(ENDURO_TEMPLATE, [
      { registrationId: ra.id, raceNumber: '1', times: { [ES1]: 62_000, [ES2]: 62_000, [ES3]: 62_000 } },
      { registrationId: rb.id, raceNumber: '2', times: { [ES1]: 61_000, [ES2]: 61_000, [ES3]: 61_000 } },
      { registrationId: rc.id, raceNumber: '3', times: { [ES1]: 70_000 } },
      { registrationId: rd.id, raceNumber: '4', times: {} },
    ]);
    expect(
      snap.enduroRows.map(({ registrationId, position, specials, totalMs, gapMs, status, points, controls, chPenaltyMs }) => ({ registrationId, position, specials, totalMs, gapMs, status, points, controls, chPenaltyMs })),
    ).toEqual(expected);
    expect(snap).toMatchObject({ controls: [], chPenalty: ENDURO_TEMPLATE.chPenalty });
    expect(snap.enduroRows[0]).toMatchObject({ startAt: null, passages: [], controls: [], chPenaltyMs: 0 });
    expect(snap.enduroRows.map((r) => r.fullName)).toEqual(['Bruno Lima', 'Ana Souza', 'Caio Mendes', 'Dani Reis']);
    expect(snap.enduroRows[3]).toMatchObject({ position: null, status: 'INCOMPLETE', totalMs: null, specials: [null, null, null], points: 0 });

    expect(snap.dayStandings).toHaveLength(4);
    expect(snap.dayStandings[0]).toMatchObject({ position: 1, totalPoints: 25, raceNumber: '2', heats: [{ heatId: 'enduro-day', status: 'CLASSIFIED', position: 1, points: 25 }] });
    expect(snap.dayStandings[2]).toMatchObject({ position: null, totalPoints: 0, heats: [{ heatId: 'enduro-day', status: 'NOT_CLASSIFIED', position: null, points: 0 }] });

    expect(snap.dayStandings[3]).toMatchObject({ position: null, totalPoints: 0, heats: [{ heatId: 'enduro-day', status: 'NOT_CLASSIFIED', position: null, points: 0 }] });
    // O PDF lista os dois que não completaram com "Não completou" no lugar da posição.
    const doc = JSON.stringify(buildEnduroPdfDoc(snap, { revision: 1, officializedAt: now.getTime(), reopened: false, supersededBy: null }, { brandName: 'MXPro', primaryColor: '#111111', logo: null, nameMode: 'FULL_NAME' }));
    expect(doc.match(/Não completou/g)).toHaveLength(2);

    const row = await db.officialResult.findFirstOrThrow({ where: { eventCategoryId: s.ec.id } });
    expect(row.eventCount).toBe(7);
    expect(row.lastEventReceivedAt).not.toBeNull();
  });

  it('sem tempos: 409 CATEGORY_DAY_NOT_READY; oficializar de novo: 409; gravar tempo: 409 RESULT_OFFICIAL', async () => {
    const w = await world();
    const s = await stage(w, 1, [{ pilot: await newPilot('Ana'), raceNumber: '1' }]);
    expect((await s.officialize()).json().code).toBe('CATEGORY_DAY_NOT_READY');
    await s.times([s.registrations[0]!.id]);
    expect((await s.officialize()).statusCode).toBe(201);
    expect((await s.officialize()).json().code).toBe('CATEGORY_DAY_OFFICIAL');
    const blocked = await org('POST', `/api/events/${s.event.id}/enduro/${s.ec.id}/${DAY}/times`, { times: [{ registrationId: s.registrations[0]!.id, specialKey: ES1, timeMs: 1_000, reason: MOTIVO }] });
    expect(blocked.statusCode).toBe(409);
    expect(blocked.json().code).toBe('RESULT_OFFICIAL');
  });

  it('a lista de resultados mostra o dia como OFFICIAL', async () => {
    const w = await world();
    const s = await stage(w, 1, [{ pilot: await newPilot('Ana'), raceNumber: '1' }]);
    await s.times([s.registrations[0]!.id]);
    await s.officialize();
    const list: CategoryDaySummaryDto[] = (await org('GET', `/api/events/${s.event.id}/results`)).json();
    expect(list.find((d) => d.eventCategoryId === s.ec.id)).toMatchObject({ day: DAY, state: 'OFFICIAL', current: { revision: 1 } });
  });
});

// ─── Arquivos ──────────────────────────────────────────────────────────────────────────────────

describe('PDF e planilha', () => {
  async function official() {
    const w = await world();
    const s = await stage(w, 1, [{ pilot: await newPilot('Ana Souza'), raceNumber: '1', team: 'Equipe X' }, { pilot: await newPilot('Bruno Lima'), raceNumber: '2' }, { pilot: await newPilot('Caio Mendes'), raceNumber: '3' }, { pilot: await newPilot('Dani Reis'), raceNumber: '4' }]);
    const [a, b, c] = s.registrations as [(typeof s.registrations)[number], (typeof s.registrations)[number], (typeof s.registrations)[number]];
    await s.times([a.id, b.id]);
    await org('POST', `/api/events/${s.event.id}/enduro/${s.ec.id}/${DAY}/times`, { times: [{ registrationId: c.id, specialKey: ES1, timeMs: 70_000 }] });
    // Uma correção, para a seção "Correções de tempo".
    await org('POST', `/api/events/${s.event.id}/enduro/${s.ec.id}/${DAY}/times`, { times: [{ registrationId: a.id, specialKey: ES2, timeMs: 59_500, reason: MOTIVO }] });
    const id = (await s.officialize()).json().id as string;
    return { s, id };
  }

  it('PDF do organizador e o público: application/pdf', async () => {
    const { s, id } = await official();
    const pdf = await org('GET', `/api/events/${s.event.id}/official-results/${id}.pdf`);
    expect(pdf.statusCode).toBe(200);
    expect(pdf.headers['content-type']).toBe('application/pdf');
    expect(pdf.rawPayload.subarray(0, 4).toString()).toBe('%PDF');
    const category = (await db.category.findFirstOrThrow()).id;
    const pub = await app.inject({ method: 'GET', url: `/api/public/live/events/${s.event.id}/official/${category}/${DAY}.pdf` });
    expect(pub.statusCode).toBe(200);
    expect(pub.headers['content-type']).toBe('application/pdf');
    expect(pub.rawPayload.subarray(0, 4).toString()).toBe('%PDF');
  });

  it('planilha: cabeçalhos ES1…, Total e Dif., valores do snapshot e a aba de correções', async () => {
    const { s, id } = await official();
    const res = await org('GET', `/api/events/${s.event.id}/official-results/${id}.xlsx`);
    expect(res.statusCode).toBe(200);
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(res.rawPayload as unknown as ExcelJS.Buffer);
    const ws = wb.getWorksheet('Resultado')!;
    const header = (ws.getRow(1).values as (string | undefined)[]).slice(1);
    expect(header).toEqual(['POS', 'Nº', 'Piloto', 'Equipe', 'Moto', 'ES1 (ms)', 'ES1', 'ES2 (ms)', 'ES2', 'ES3 (ms)', 'ES3', 'Total (ms)', 'Total', 'Dif. (ms)', 'Dif.', 'Situação', 'Pts']);
    const snap = await s.snapshotOf();
    const first = snap.enduroRows[0]!;
    const cells = (ws.getRow(2).values as unknown[]).slice(1);
    expect(cells.slice(0, 5)).toEqual([1, '1', 'Ana Souza', 'Equipe X', 'KTM 300']);
    expect(cells[5]).toBe(first.specials[0]);
    expect(cells[6]).toBe('1:01.000');
    expect(cells[7]).toBe(59_500);
    expect(cells[11]).toBe(first.totalMs);
    expect(cells[12]).toBe('3:01.500');
    expect(cells[16]).toBe(first.points);
    expect((ws.getRow(3).values as unknown[])[15]).toBe('+0:04.500');
    expect((ws.getRow(4).values as unknown[])[1]).toBe('Não completou');
    expect((ws.getRow(5).values as unknown[]).slice(1, 4)).toEqual(['Não completou', '4', 'Dani Reis']);
    expect((ws.getRow(5).values as unknown[])[16]).toBe('Não completou');
    const corr = wb.getWorksheet('Correções de tempo')!;
    expect((corr.getRow(2).values as unknown[]).slice(1)).toEqual(['1', 'Ana Souza', 'ES2', 61_000, '1:01.000', 59_500, '0:59.500', MOTIVO, expect.any(String)]);
  });

  it('snapshot de motocross antigo, sem `kind`, continua gerando PDF e planilha', async () => {
    const w = await world();
    const s = await stage(w, 1, [{ pilot: await newPilot('Ana'), raceNumber: '1' }]);
    const legacy: OfficialSnapshot = {
      schemaVersion: 1,
      event: { id: s.event.id, name: 'Etapa 1', timeZone: 'America/Sao_Paulo' },
      category: { eventCategoryId: s.ec.id, categoryId: w.category.id, name: 'Enduro Pro' },
      day: DAY,
      heats: [],
      dayStandings: [],
      corrections: [],
    };
    const row = await db.officialResult.create({
      data: { eventId: s.event.id, eventCategoryId: s.ec.id, day: DAY, revision: 1, officializedAt: now, officializedById: (await db.user.findFirstOrThrow({ where: { role: 'ORGANIZER' } })).id, eventCount: 0, snapshot: legacy as object },
    });
    const pdf = await org('GET', `/api/events/${s.event.id}/official-results/${row.id}.pdf`);
    expect(pdf.statusCode).toBe(200);
    expect(pdf.rawPayload.subarray(0, 4).toString()).toBe('%PDF');
    const xlsx = await org('GET', `/api/events/${s.event.id}/official-results/${row.id}.xlsx`);
    expect(xlsx.statusCode).toBe(200);
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(xlsx.rawPayload as unknown as ExcelJS.Buffer);
    expect(wb.getWorksheet('Geral do dia')).toBeDefined();
  });
});

describe('oficializar com controles de horário (CH)', () => {
  async function officialWithCh() {
    const w = await world();
    const s = await stage(w, 1, [{ pilot: await newPilot('Ana Souza'), raceNumber: '1' }, { pilot: await newPilot('Bruno Lima'), raceNumber: '2' }, { pilot: await newPilot('Caio Mendes'), raceNumber: '3' }], {
      config: CONFIG_CH,
    });
    const [a, b, c] = s.registrations as [(typeof s.registrations)[number], (typeof s.registrations)[number], (typeof s.registrations)[number]];
    await s.startGrid(); // Ana 08:00:00, Bruno 08:00:30 (minuto 08:00), Caio 08:01:00
    await s.times([b.id, a.id, c.id]); // especiais: Bruno 3×61 s, Ana 3×62 s, Caio 3×63 s
    const passagens = await s.post({
      times: [
        { registrationId: a.id, specialKey: CH1, timeMs: hm(9, 2) },
        { registrationId: a.id, specialKey: CH2, timeMs: hm(9, 57) }, // −3 min: 2 min de adiantamento = 2:00
        { registrationId: b.id, specialKey: CH1, timeMs: hm(9, 0) },
        { registrationId: b.id, specialKey: CH2, timeMs: hm(10, 0) },
        { registrationId: c.id, specialKey: CH1, timeMs: hm(9, 41) }, // +40 min: fora do tempo máximo
        { registrationId: c.id, specialKey: CH2, timeMs: hm(10, 1) },
      ],
    });
    expect(passagens.statusCode).toBe(200);
    // Correção da passagem da Ana no CH1: 09:02 → 09:03 (+3 min: 2 min de atraso = 1:00).
    expect((await s.post({ times: [{ registrationId: a.id, specialKey: CH1, timeMs: hm(9, 3), reason: MOTIVO }] })).statusCode).toBe(200);
    const id = (await s.officialize()).json().id as string;
    return { s, id, a, b, c };
  }

  it('snapshot leva os CH, a penalidade, a largada, as passagens e o detalhe; a grade oficial mostra o mesmo', async () => {
    const { s, a, c } = await officialWithCh();
    const snap = await s.snapshotOf();
    expect(snap).toMatchObject({ controls: CONFIG_CH.controls, chPenalty: CONFIG_CH.chPenalty });
    expect(snap.enduroRows.map((r) => r.raceNumber)).toEqual(['2', '1', '3']);
    expect(snap.enduroRows[1]).toMatchObject({
      registrationId: a.id,
      position: 2,
      startAt: '2027-03-13T11:00:00.000Z',
      passages: [543, 597],
      controls: [
        { passage: 543, deviation: 3, penaltyMs: 60_000 },
        { passage: 597, deviation: -3, penaltyMs: 120_000 },
      ],
      chPenaltyMs: 180_000,
      totalMs: 186_000 + 180_000,
    });
    expect(snap.enduroRows[2]).toMatchObject({ registrationId: c.id, position: null, status: 'OUT_OF_TIME', points: 0, startAt: '2027-03-13T11:01:00.000Z' });
    expect(snap.corrections).toEqual([expect.objectContaining({ raceNumber: '1', specialName: 'CH1', kind: 'CONTROL', beforeMs: hm(9, 2), afterMs: hm(9, 3), reason: MOTIVO })]);

    const grid = (await org('GET', `/api/events/${s.event.id}/enduro/${s.ec.id}/${DAY}`)).json() as EnduroGridDto;
    expect(grid).toMatchObject({ state: 'OFFICIAL', controls: CONFIG_CH.controls, chPenalty: CONFIG_CH.chPenalty, startGridGenerated: true });
    expect(grid.rows.find((r) => r.registrationId === a.id)).toMatchObject({
      startAt: '2027-03-13T11:00:00.000Z',
      controls: { [CH1]: 543, [CH2]: 597 },
      result: { position: 2, chPenaltyMs: 180_000, controls: [{ deviation: 3 }, { deviation: -3 }] },
    });
    expect(grid.rows.find((r) => r.registrationId === c.id)!.result.status).toBe('OUT_OF_TIME');
  });

  it('PDF: coluna Penal. CH antes de Total e "Fora do tempo máximo" no lugar da posição', async () => {
    const { s, id } = await officialWithCh();
    const doc = JSON.stringify(buildEnduroPdfDoc(await s.snapshotOf(), PDF_REVISION, PDF_BRANDING));
    expect(doc).toMatch(/"PENAL\. CH".*"TOTAL"/);
    expect(doc).toContain('+3:00');
    expect(doc.match(/Fora do tempo máximo/g)).toHaveLength(1);
    expect(doc).toContain('ESPECIAL / CH');
    expect(doc).toMatch(/"09:02".*"09:03"/);
    const pdf = await org('GET', `/api/events/${s.event.id}/official-results/${id}.pdf`);
    expect(pdf.statusCode).toBe(200);
    expect(pdf.rawPayload.subarray(0, 4).toString()).toBe('%PDF');
  });

  it('planilha: uma coluna HH:mm por CH, Penal. CH antes de Total, situação e correção de CH em horário', async () => {
    const { s, id } = await officialWithCh();
    const res = await org('GET', `/api/events/${s.event.id}/official-results/${id}.xlsx`);
    expect(res.statusCode).toBe(200);
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(res.rawPayload as unknown as ExcelJS.Buffer);
    const ws = wb.getWorksheet('Resultado')!;
    expect((ws.getRow(1).values as unknown[]).slice(1)).toEqual([
      'POS', 'Nº', 'Piloto', 'Equipe', 'Moto', 'ES1 (ms)', 'ES1', 'ES2 (ms)', 'ES2', 'ES3 (ms)', 'ES3',
      'CH1', 'CH2', 'Penal. CH (ms)', 'Penal. CH', 'Total (ms)', 'Total', 'Dif. (ms)', 'Dif.', 'Situação', 'Pts',
    ]);
    const cells = (n: number) => (ws.getRow(n).values as unknown[]).slice(1);
    expect(cells(2).slice(11, 15)).toEqual(['09:00', '10:00', 0, '-']);
    expect(cells(3).slice(11, 17)).toEqual(['09:03', '09:57', 180_000, '+3:00', 366_000, '6:06.000']);
    expect(cells(4)[0]).toBe('Fora do tempo máximo');
    expect(cells(4)[19]).toBe('Fora do tempo máximo');
    const corr = wb.getWorksheet('Correções de tempo')!;
    expect((corr.getRow(1).values as unknown[])[3]).toBe('Especial / CH');
    expect((corr.getRow(2).values as unknown[]).slice(1, 8)).toEqual(['1', 'Ana Souza', 'CH1', hm(9, 2), '09:02', hm(9, 3), '09:03']);
  });

  it('snapshot de Enduro antigo, sem os campos de CH: grade, PDF e planilha continuam saindo como antes', async () => {
    const w = await world();
    const s = await stage(w, 1, [{ pilot: await newPilot('Ana'), raceNumber: '1' }]);
    await s.times([s.registrations[0]!.id]);
    const id = (await s.officialize()).json().id as string;
    // Tira do snapshot gravado os campos que só existem depois dos CH.
    const snap = await s.snapshotOf();
    const { controls: _c, chPenalty: _p, ...rest } = snap;
    const legacy = { ...rest, enduroRows: snap.enduroRows.map(({ startAt: _s, passages: _ps, controls: _ct, chPenaltyMs: _m, ...r }) => r) };
    await db.officialResult.update({ where: { id }, data: { snapshot: legacy as object } });

    const grid = (await org('GET', `/api/events/${s.event.id}/enduro/${s.ec.id}/${DAY}`)).json() as EnduroGridDto;
    expect(grid).toMatchObject({ state: 'OFFICIAL', controls: [], chPenalty: ENDURO_TEMPLATE.chPenalty });
    expect(grid.rows[0]).toMatchObject({ startAt: null, controls: {}, result: { position: 1, chPenaltyMs: 0, controls: [] } });

    const pdf = await org('GET', `/api/events/${s.event.id}/official-results/${id}.pdf`);
    expect(pdf.statusCode).toBe(200);
    expect(JSON.stringify(buildEnduroPdfDoc(legacy as EnduroOfficialSnapshot, PDF_REVISION, PDF_BRANDING))).not.toContain('PENAL. CH');
    const xlsx = await org('GET', `/api/events/${s.event.id}/official-results/${id}.xlsx`);
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(xlsx.rawPayload as unknown as ExcelJS.Buffer);
    expect((wb.getWorksheet('Resultado')!.getRow(1).values as unknown[]).slice(1)).toEqual([
      'POS', 'Nº', 'Piloto', 'Equipe', 'Moto', 'ES1 (ms)', 'ES1', 'ES2 (ms)', 'ES2', 'ES3 (ms)', 'ES3', 'Total (ms)', 'Total', 'Dif. (ms)', 'Dif.', 'Situação', 'Pts',
    ]);
  });
});

// ─── Campeonato ────────────────────────────────────────────────────────────────────────────────

describe('ranking do campeonato com etapas de Enduro', () => {
  it('soma os pontos, conta vitória e pódio pela posição do dia e desempata por contagem', async () => {
    const w = await world();
    // 8 pilotos nas duas etapas. Etapa 1: Ana 1ª, Bruno 3º. Etapa 2: Bruno 4º, Ana 8ª. Os dois somam 38.
    const names = ['Ana', 'Bruno', 'F1', 'F2', 'F3', 'F4', 'F5', 'F6'];
    const ps = await Promise.all(names.map((n) => newPilot(n)));
    const regs = ps.map((p, i) => ({ pilot: p, raceNumber: String(i + 1) }));
    const s1 = await stage(w, 1, regs);
    const s2 = await stage(w, 2, regs);
    const ids = (s: typeof s1) => Object.fromEntries(s.registrations.map((r, i) => [names[i]!, r.id])) as Record<string, string>;
    const i1 = ids(s1);
    const i2 = ids(s2);
    await s1.times(['Ana', 'F1', 'Bruno', 'F2', 'F3', 'F4', 'F5', 'F6'].map((n) => i1[n]!));
    await s2.times(['F1', 'F2', 'F3', 'Bruno', 'F4', 'F5', 'F6', 'Ana'].map((n) => i2[n]!));
    expect((await s1.officialize()).statusCode).toBe(201);
    expect((await s2.officialize()).statusCode).toBe(201);

    const cat = (await standings(w.championship.id)).categories[0]!;
    const ana = cat.rows.find((r) => r.name === 'Ana')!;
    const bruno = cat.rows.find((r) => r.name === 'Bruno')!;
    expect(ana).toMatchObject({ total: 38, wins: 1, podiums: 1, stages: [{ points: 25 }, { points: 13 }] });
    expect(bruno).toMatchObject({ total: 38, wins: 0, podiums: 1, stages: [{ points: 20 }, { points: 18 }] });
    // Empate em 38 pontos: a vitória (contagem) põe a Ana na frente; a última etapa favoreceria o Bruno.
    expect(cat.rows.filter((r) => r.total === 38).map((r) => r.name)).toEqual(['Ana', 'Bruno']);
    expect(ana.position).toBeLessThan(bruno.position);
    expect(cat.stages.map((st) => st.held)).toEqual([true, true]);
  });

  it('reabrir, corrigir um tempo e oficializar de novo: ranking novo, revisão 2, a 1 continua guardada', async () => {
    const w = await world();
    const [a, b] = [await newPilot('Ana'), await newPilot('Bruno')];
    const s = await stage(w, 1, [{ pilot: a, raceNumber: '1' }, { pilot: b, raceNumber: '2' }]);
    const [ra, rb] = s.registrations as [(typeof s.registrations)[number], (typeof s.registrations)[number]];
    await s.times([ra.id, rb.id]);
    const first = (await s.officialize()).json();
    let cat = (await standings(w.championship.id)).categories[0]!;
    expect(cat.rows.map((r) => [r.name, r.total])).toEqual([['Ana', 25], ['Bruno', 22]]);

    // Corrigir sem reabrir é recusado.
    const closed = await org('POST', `/api/events/${s.event.id}/enduro/${s.ec.id}/${DAY}/times`, { times: [{ registrationId: ra.id, specialKey: ES1, timeMs: 90_000, reason: MOTIVO }] });
    expect(closed.json().code).toBe('RESULT_OFFICIAL');

    expect((await org('POST', `/api/events/${s.event.id}/official-results/${first.id}/reopen`, { reason: 'Tempo da ES1 digitado errado' })).statusCode).toBe(200);
    const fix = await org('POST', `/api/events/${s.event.id}/enduro/${s.ec.id}/${DAY}/times`, { times: [{ registrationId: ra.id, specialKey: ES1, timeMs: 90_000, reason: MOTIVO }] });
    expect(fix.statusCode).toBe(200);
    const second = await s.officialize();
    expect(second.statusCode).toBe(201);
    expect(second.json().revision).toBe(2);

    cat = (await standings(w.championship.id)).categories[0]!;
    expect(cat.rows.map((r) => [r.name, r.total])).toEqual([['Bruno', 25], ['Ana', 22]]);
    expect(cat.rows[0]).toMatchObject({ wins: 1 });

    const revs = await db.officialResult.findMany({ where: { eventCategoryId: s.ec.id }, orderBy: { revision: 'asc' }, select: { revision: true, reopenedAt: true } });
    expect(revs.map((r) => [r.revision, r.reopenedAt !== null])).toEqual([[1, true], [2, false]]);
    // A correção entra na seção de correções da revisão 2.
    expect((await s.snapshotOf(2)).corrections).toEqual([expect.objectContaining({ raceNumber: '1', specialName: 'ES1', beforeMs: 61_000, afterMs: 90_000, reason: MOTIVO })]);
    // O PDF da revisão 1 (reaberta) ainda sai, com marca d'água.
    const pdf1 = await org('GET', `/api/events/${s.event.id}/official-results/${first.id}.pdf`);
    expect(pdf1.statusCode).toBe(200);
    const list: CategoryDaySummaryDto[] = (await org('GET', `/api/events/${s.event.id}/results`)).json();
    expect(list.find((d) => d.eventCategoryId === s.ec.id)).toMatchObject({ state: 'OFFICIAL', current: { revision: 2 } });
  });
});

// ─── Área do piloto ────────────────────────────────────────────────────────────────────────────

describe('área do piloto', () => {
  it('o histórico traz o Enduro com posição, pontos, `heats` vazio e o PDF; o resumo conta o dia como uma bateria', async () => {
    const w = await world();
    const [a, b, c] = [await newPilot('Ana'), await newPilot('Bruno'), await newPilot('Caio')];
    const s = await stage(w, 1, [{ pilot: a, raceNumber: '1' }, { pilot: b, raceNumber: '2' }, { pilot: c, raceNumber: '3' }]);
    await s.times(s.registrations.map((r) => r.id));
    await s.officialize();

    const historyOf = async (email: string) => (await (await loginAs(email))('/api/me/pilot/history')).json() as PilotHistoryItemDto[];
    const category = w.category.id;
    expect(await historyOf(a.email!)).toEqual([
      expect.objectContaining({ eventId: s.event.id, categoryName: 'Enduro Pro', day: DAY, position: 1, totalPoints: 25, heats: [], officialPdfUrl: `/api/public/live/events/${s.event.id}/official/${category}/${DAY}.pdf` }),
    ]);
    expect(await historyOf(c.email!)).toEqual([expect.objectContaining({ position: 3, totalPoints: 20, heats: [] })]);

    const summary = async (email: string) => (await (await loginAs(email))('/api/me/pilot/summary')).json() as PilotSummaryDto;
    expect(await summary(a.email!)).toMatchObject({ stagesRaced: 1, heatWins: 1, podiums: 1, bestDayPosition: 1 });
    expect(await summary(c.email!)).toMatchObject({ stagesRaced: 1, heatWins: 0, podiums: 1, bestDayPosition: 3 });
  });
});

// ─── Rotas públicas ────────────────────────────────────────────────────────────────────────────

describe('rotas públicas', () => {
  const dayUrl = (eventId: string, categoryId: string) => `/api/public/live/events/${eventId}/categories/${categoryId}/day?dia=${DAY}`;

  it('sem oficial: provisório com os tempos digitados; com oficial: o congelado. Nunca dados pessoais', async () => {
    const w = await world();
    const s = await stage(w, 1, [{ pilot: await newPilot('Ana Souza'), raceNumber: '1', team: 'Equipe X' }, { pilot: await newPilot('Bruno Lima'), raceNumber: '2' }]);
    const before = await app.inject({ method: 'GET', url: dayUrl(s.event.id, w.category.id) });
    expect(before.statusCode).toBe(200);
    // Sem tempo nenhum: todo confirmado aparece como "não completou", sem posição.
    expect(before.json()).toMatchObject({ provisional: true, official: null, heatIds: [], specials: ['ES1', 'ES2', 'ES3'] });
    expect((before.json() as LiveDayDto).rows.map((r) => [r.position, r.enduro?.status])).toEqual([
      [null, 'INCOMPLETE'],
      [null, 'INCOMPLETE'],
    ]);
    // Evento com Enduro: os dias do evento já são públicos antes do oficial.
    expect((await app.inject({ method: 'GET', url: `/api/public/live/events/${s.event.id}` })).json().days).toEqual([DAY]);

    // Digitou os tempos: o ao vivo já mostra a classificação provisória, com total e diferença.
    await s.times([s.registrations[1]!.id, s.registrations[0]!.id]);
    const live = (await app.inject({ method: 'GET', url: dayUrl(s.event.id, w.category.id) })).json() as LiveDayDto;
    expect(live).toMatchObject({ provisional: true, official: null });
    expect(live.rows).toEqual([
      {
        position: 1,
        raceNumber: '2',
        displayName: 'Bruno Lima',
        team: null,
        totalPoints: 25,
        heats: [],
        enduro: { specials: [61_000, 61_000, 61_000], chPenaltyMs: 0, totalMs: 183_000, gapMs: null, status: 'FINISHED' },
      },
      {
        position: 2,
        raceNumber: '1',
        displayName: 'Ana Souza',
        team: 'Equipe X',
        totalPoints: 22,
        heats: [],
        enduro: { specials: [62_000, 62_000, 62_000], chPenaltyMs: 0, totalMs: 186_000, gapMs: 3_000, status: 'FINISHED' },
      },
    ]);

    expect((await s.officialize()).statusCode).toBe(201);
    const res = await app.inject({ method: 'GET', url: dayUrl(s.event.id, w.category.id) });
    expect(res.statusCode).toBe(200);
    const dto: LiveDayDto = res.json();
    expect(dto).toMatchObject({ provisional: false, official: { revision: 1 }, heatIds: [] });
    expect(dto.rows.map((r) => [r.position, r.raceNumber, r.displayName, r.enduro?.totalMs])).toEqual([
      [1, '2', 'Bruno Lima', 183_000],
      [2, '1', 'Ana Souza', 186_000],
    ]);
    expect(res.body).not.toContain('@');
    // A página do evento continua abrindo com a categoria Enduro e o oficial vigente.
    const ev = await app.inject({ method: 'GET', url: `/api/public/live/events/${s.event.id}` });
    expect(ev.statusCode).toBe(200);
    expect(ev.json().days).toEqual([DAY]);
    // Sem `dia`, a rota do dia já acha o dia do Enduro.
    const auto = await app.inject({ method: 'GET', url: `/api/public/live/events/${s.event.id}/categories/${w.category.id}/day` });
    expect(auto.statusCode).toBe(200);
    expect(auto.json()).toMatchObject({ day: DAY, official: { revision: 1 } });
    expect(ev.json().officials).toEqual([{ categoryId: w.category.id, day: DAY, revision: 1 }]);
  });

  it('gravar tempos e gerar o grid avisam quem assiste (`day`), com o id do catálogo', async () => {
    const w = await world();
    const s = await stage(w, 1, [{ pilot: await newPilot('Ana Souza'), raceNumber: '1' }]);
    const sent: [string, unknown][] = [];
    const stop = app.live.subscribe(s.event.id, (event, data) => sent.push([event, data]));
    await s.times([s.registrations[0]!.id]);
    await s.startGrid();
    stop();
    expect(sent).toEqual([
      ['day', { categoryId: w.category.id, day: DAY }],
      ['day', { categoryId: w.category.id, day: DAY }],
    ]);
  });
});

