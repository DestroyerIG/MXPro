import type { PrismaClient } from '@mxpro/db';
import { MOTOCROSS_TEMPLATE, type TimingEventInput } from '@mxpro/rules-engine';
import type { OfficialCorrection, OfficialDayRow, OfficialHeat, OfficialRow, OfficialSnapshot } from '@mxpro/shared';
import ExcelJS from 'exceljs';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { type PdfBranding, type PdfRevision, buildOfficialPdfDoc, renderPdf } from '../src/results/official-pdf.ts';
import { buildOfficialXlsx } from '../src/results/official-xlsx.ts';
import { FileCache, fetchLogo, officialFile, officialFileName, officialPdfBuffer } from '../src/results/official-files.ts';
import { formatGap as webFormatGap, formatPenalty as webFormatPenalty, msToDisplay as webMsToDisplay } from '../../web/src/app/shared/format/race-time.ts';
import { formatPenalty, gapText, msToDisplay } from '../src/results/official-format.ts';
import { actingAs, createUser, integrationApp, resetDb, testDb } from './db-helpers.ts';

/** PDF e planilha do resultado oficial (fase 6b, spec §5.6): layout, LGPD, logo e rotas. */

// ─── Snapshot fixo ──────────────────────────────────────────────────────────────────────────────

const REASON = 'corte de pista na curva 4';
const UNDO_REASON = 'toque duplicado do cronometrista';

function heatRows(): OfficialRow[] {
  return [
    {
      position: 1,
      registrationId: 'r1',
      raceNumber: '14',
      fullName: 'João Ávila',
      team: 'Equipe Serra',
      bike: 'Honda CRF 250F',
      laps: 10,
      totalTimeMs: 735_120,
      bestLapMs: 72_431,
      gap: { type: 'LEADER' },
      status: 'CLASSIFIED',
      penaltyMs: 0,
      points: 25,
    },
    {
      position: 2,
      registrationId: 'r2',
      raceNumber: '22',
      fullName: 'Bruno Costa',
      team: null,
      bike: 'Yamaha YZ 250F',
      laps: 10,
      totalTimeMs: 737_950,
      bestLapMs: 73_002,
      gap: { type: 'TIME', ms: 2_830 },
      status: 'CLASSIFIED',
      penaltyMs: 10_000,
      points: 22,
    },
    {
      position: null,
      registrationId: 'r3',
      raceNumber: '31',
      fullName: 'Carlos Lima',
      team: null,
      bike: 'KTM 250 SX-F',
      laps: 6,
      totalTimeMs: null,
      bestLapMs: 74_100,
      gap: null,
      status: 'DSQ',
      penaltyMs: 0,
      points: 0,
    },
  ];
}

function snapshotWith(heatCount: number): OfficialSnapshot {
  const heats: OfficialHeat[] = Array.from({ length: heatCount }, (_, i) => ({
    heatId: `h${i + 1}`,
    name: `Bateria ${i + 1}`,
    startedAt: Date.parse('2026-12-14T13:00:00Z') + i * 3_600_000,
    flagAt: Date.parse('2026-12-14T13:20:00Z') + i * 3_600_000,
    configVersionId: 'cv1',
    rows: heatRows(),
  }));
  const day = (regId: string, raceNumber: string, fullName: string, team: string | null, bike: string, position: number | null, pts: number, status: OfficialRow['status']): OfficialDayRow => ({
    position,
    registrationId: regId,
    raceNumber,
    fullName,
    team,
    bike,
    totalPoints: pts * heatCount,
    heats: heats.map((h) => ({ heatId: h.heatId, status, position: status === 'CLASSIFIED' ? position : null, points: pts })),
  });
  const corrections: OfficialCorrection[] = [
    { heatId: 'h1', heatName: 'Bateria 1', raceNumber: '22', fullName: 'Bruno Costa', kind: 'PENALTY', penaltyMs: 10_000, reason: REASON, at: Date.parse('2026-12-14T13:25:00Z') },
    { heatId: 'h1', heatName: 'Bateria 1', raceNumber: '31', fullName: 'Carlos Lima', kind: 'DSQ', penaltyMs: null, reason: 'Ultrapassagem sob bandeira amarela', at: Date.parse('2026-12-14T13:26:00Z') },
    { heatId: 'h1', heatName: 'Bateria 1', raceNumber: '99', fullName: null, kind: 'DISCARD', penaltyMs: null, reason: 'Moto de apoio', at: Date.parse('2026-12-14T13:27:00Z') },
    { heatId: 'h1', heatName: 'Bateria 1', raceNumber: '14', fullName: 'João Ávila', kind: 'UNDO', penaltyMs: null, reason: UNDO_REASON, at: Date.parse('2026-12-14T13:28:00Z') },
  ];
  return {
    schemaVersion: 1,
    event: { id: 'e1', name: 'Copa Verão – Etapa 2', timeZone: 'America/Sao_Paulo' },
    category: { eventCategoryId: 'ec1', categoryId: 'c1', name: 'MX2' },
    day: '2026-12-14',
    heats,
    dayStandings: [
      day('r1', '14', 'João Ávila', 'Equipe Serra', 'Honda CRF 250F', 1, 25, 'CLASSIFIED'),
      day('r2', '22', 'Bruno Costa', null, 'Yamaha YZ 250F', 2, 22, 'CLASSIFIED'),
      day('r3', '31', 'Carlos Lima', null, 'KTM 250 SX-F', null, 0, 'DSQ'),
    ],
    corrections,
  };
}

const REV: PdfRevision = { revision: 1, officializedAt: Date.parse('2026-12-14T18:30:00Z'), reopened: false, supersededBy: null };
const BRAND: PdfBranding = { brandName: 'Moto Clube Serra', primaryColor: '#E8590C', logo: null, nameMode: 'FULL_NAME' };
const textOf = (doc: unknown) => JSON.stringify(doc);

// ─── PDF (documento puro) ───────────────────────────────────────────────────────────────────────

describe('buildOfficialPdfDoc', () => {
  it('cabeçalho, posições, tempos e o motivo das penalidades', () => {
    const text = textOf(buildOfficialPdfDoc(snapshotWith(2), REV, BRAND));
    expect(text).toContain('RESULTADO OFICIAL');
    expect(text).toContain('Revisão 1');
    expect(text).toContain('Copa Verão – Etapa 2');
    expect(text).toContain('MX2');
    expect(text).toContain('14/12/2026');
    expect(text).toContain('Oficializado em 14/12/2026 15:30');
    expect(text).toContain('Moto Clube Serra');
    for (const h of ['POS', 'Nº', 'PILOTO', 'EQUIPE', 'VOLTAS', 'TOTAL', 'MELHOR', 'DIF.', 'PTS', 'Geral do dia', 'Penalidades e desclassificações']) {
      expect(text).toContain(h);
    }
    expect(text).toContain('12:15.120');
    expect(text).toContain('1:12.431');
    expect(text).toContain('+2.8');
    expect(text).toContain('DSQ');
    expect(text).toContain(REASON);
    expect(text).toContain('+10 s');
    expect(text).toContain('Ultrapassagem sob bandeira amarela');
    expect(text).toContain('Moto de apoio');
  });

  it('o PDF público só lista penalidade, DSQ e descarte: o motivo de um UNDO fica de fora', () => {
    const text = textOf(buildOfficialPdfDoc(snapshotWith(1), REV, BRAND));
    expect(text).not.toContain(UNDO_REASON);
    expect(text).not.toContain('Lançamento desfeito');
  });

  it('João Ávila sai com os acentos e o PDF não leva a moto', () => {
    const text = textOf(buildOfficialPdfDoc(snapshotWith(1), REV, BRAND));
    expect(text).toContain('João Ávila');
    expect(text).not.toContain('Honda');
    expect(text).not.toContain('Yamaha');
  });

  it('retrato com 5 baterias e paisagem com 6', () => {
    expect(buildOfficialPdfDoc(snapshotWith(5), REV, BRAND).pageOrientation).toBe('portrait');
    expect(buildOfficialPdfDoc(snapshotWith(6), REV, BRAND).pageOrientation).toBe('landscape');
    expect(buildOfficialPdfDoc(snapshotWith(6), REV, BRAND).pageSize).toBe('A4');
  });

  it('nameMode INITIALS: nenhum nome completo no documento (nem nas correções)', () => {
    const text = textOf(buildOfficialPdfDoc(snapshotWith(2), REV, { ...BRAND, nameMode: 'INITIALS' }));
    expect(text).not.toContain('João Ávila');
    expect(text).not.toContain('Bruno Costa');
    expect(text).not.toContain('Carlos Lima');
    expect(text).toContain('J. Á.');
    expect(text).toContain('B. C.');
  });

  it('marca d’água: sem marca na vigente; "REABERTO" e "SUBSTITUÍDO PELA REVISÃO 2"', () => {
    expect(buildOfficialPdfDoc(snapshotWith(1), REV, BRAND).watermark).toBeUndefined();
    const reopened = buildOfficialPdfDoc(snapshotWith(1), { ...REV, reopened: true }, BRAND);
    expect(reopened.watermark).toMatchObject({ text: 'REABERTO' });
    const superseded = buildOfficialPdfDoc(snapshotWith(1), { ...REV, reopened: true, supersededBy: 2 }, BRAND);
    expect(superseded.watermark).toMatchObject({ text: 'SUBSTITUÍDO PELA REVISÃO 2' });
  });

  it('sem logo: a marca em texto; com logo: a imagem', () => {
    expect(textOf(buildOfficialPdfDoc(snapshotWith(1), REV, BRAND))).toContain('Moto Clube Serra');
    const png = buildOfficialPdfDoc(snapshotWith(1), REV, { ...BRAND, logo: { kind: 'png', data: 'data:image/png;base64,AAAA' } });
    expect(textOf(png)).toContain('data:image/png;base64,AAAA');
    const svg = buildOfficialPdfDoc(snapshotWith(1), REV, { ...BRAND, logo: { kind: 'svg', data: '<svg xmlns="http://www.w3.org/2000/svg"/>' } });
    expect(textOf(svg)).toContain('<svg');
  });
});

// ─── PDF (renderização) ─────────────────────────────────────────────────────────────────────────

const SVG_LOGO = '<svg xmlns="http://www.w3.org/2000/svg" width="100" height="40"><rect width="100" height="40" fill="#123456"/></svg>';

describe('renderPdf', () => {
  it('devolve um PDF válido (acentos e paisagem)', async () => {
    const buf = await renderPdf(buildOfficialPdfDoc(snapshotWith(6), { ...REV, reopened: true, supersededBy: 2 }, BRAND));
    expect(Buffer.isBuffer(buf)).toBe(true);
    expect(buf.subarray(0, 5).toString('latin1')).toBe('%PDF-');
  });

  it('logo SVG válido entra; logo quebrado cai no texto da marca e o PDF não falha', async () => {
    const ok = await officialPdfBuffer(snapshotWith(1), REV, { ...BRAND, logo: { kind: 'svg', data: SVG_LOGO } });
    expect(ok.subarray(0, 5).toString('latin1')).toBe('%PDF-');
    const brokenPng = await officialPdfBuffer(snapshotWith(1), REV, { ...BRAND, logo: { kind: 'png', data: 'data:image/png;base64,bm90LWEtcG5n' } });
    expect(brokenPng.subarray(0, 5).toString('latin1')).toBe('%PDF-');
    const brokenSvg = await officialPdfBuffer(snapshotWith(1), REV, { ...BRAND, logo: { kind: 'svg', data: '<svg><<<' } });
    expect(brokenSvg.subarray(0, 5).toString('latin1')).toBe('%PDF-');
  });
});

// ─── Logo ───────────────────────────────────────────────────────────────────────────────────────

const response = (body: BodyInit, contentType: string, status = 200) => new Response(body, { status, headers: { 'content-type': contentType } });

describe('fetchLogo', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('sem URL: null, sem chamar a rede', async () => {
    const fetcher = vi.fn();
    expect(await fetchLogo(null, fetcher)).toBeNull();
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('estoura o tempo de 3 s: null', async () => {
    vi.useFakeTimers();
    const never = vi.fn(() => new Promise<Response>(() => {}));
    const pending = fetchLogo('https://cdn.test/logo.png', never);
    await vi.advanceTimersByTimeAsync(3_000);
    expect(await pending).toBeNull();
  });

  it('404, text/html, erro de rede ou mais de 1 MB: null', async () => {
    expect(await fetchLogo('https://cdn.test/logo.png', async () => response('não achei', 'image/png', 404))).toBeNull();
    expect(await fetchLogo('https://cdn.test/logo.png', async () => response('<html></html>', 'text/html'))).toBeNull();
    expect(await fetchLogo('https://cdn.test/logo.png', async () => Promise.reject(new Error('rede')))).toBeNull();
    expect(await fetchLogo('https://cdn.test/logo.png', async () => response(new Uint8Array(1024 * 1024 + 1), 'image/png'))).toBeNull();
  });

  it('não segue redirecionamento (um 3xx poderia levar a um endereço interno)', async () => {
    const fetcher = vi.fn(async () => response(new Uint8Array([137, 80, 78, 71]), 'image/png'));
    await fetchLogo('https://cdn.test/logo.png', fetcher);
    expect(fetcher).toHaveBeenCalledWith('https://cdn.test/logo.png', expect.objectContaining({ redirect: 'error' }));
  });

  it('PNG, JPEG e SVG aceitos', async () => {
    const png = await fetchLogo('https://cdn.test/logo.png', async () => response(new Uint8Array([137, 80, 78, 71]), 'image/png'));
    expect(png).toEqual({ kind: 'png', data: 'data:image/png;base64,iVBORw==' });
    const jpeg = await fetchLogo('https://cdn.test/logo.jpg', async () => response(new Uint8Array([255, 216, 255]), 'image/jpeg; charset=binary'));
    expect(jpeg?.kind).toBe('jpeg');
    const svg = await fetchLogo('https://cdn.test/logo.svg', async () => response(SVG_LOGO, 'image/svg+xml'));
    expect(svg).toEqual({ kind: 'svg', data: SVG_LOGO });
  });

  it('o doc usa o brandName quando o logo falha', async () => {
    const logo = await fetchLogo('https://cdn.test/logo.png', async () => response('<html></html>', 'text/html'));
    const text = textOf(buildOfficialPdfDoc(snapshotWith(1), REV, { ...BRAND, logo }));
    expect(text).toContain('Moto Clube Serra');
    expect(text).not.toContain('"image"');
  });
});

// ─── Mesma formatação da tela ───────────────────────────────────────────────────────────────────

describe('formatação igual à do front (race-time.ts)', () => {
  it('tempo m:ss.mmm', () => {
    for (const ms of [0, 5_007, 45_000, 72_431, 62_431, 599_999, 735_120, 3_661_000]) expect(msToDisplay(ms)).toBe(webMsToDisplay(ms));
    expect(msToDisplay(72_431)).toBe('1:12.431');
    expect(msToDisplay(5_007)).toBe('0:05.007');
    expect(msToDisplay(3_600_000 + 61_000)).toBe('61:01.000');
  });

  it('diferença para o líder e penalidade', () => {
    expect(gapText({ type: 'LEADER' })).toBe(webFormatGap({ kind: 'leader' }));
    for (const ms of [450, 2_830, 2_899, 59_999, 75_250]) expect(gapText({ type: 'TIME', ms })).toBe(webFormatGap({ kind: 'time', ms }));
    for (const laps of [1, 3]) expect(gapText({ type: 'LAPS', laps })).toBe(webFormatGap({ kind: 'laps', laps }));
    expect(gapText({ type: 'TIME', ms: 2_899 })).toBe('+2.8');
    expect(gapText({ type: 'TIME', ms: 75_250 })).toBe('+1:15.2');
    expect(gapText({ type: 'LAPS', laps: 1 })).toBe('+1 volta');
    for (const ms of [10_000, 2_500, 30_000]) expect(formatPenalty(ms)).toBe(webFormatPenalty(ms));
  });
});

// ─── Nome do arquivo e cache ────────────────────────────────────────────────────────────────────

describe('officialFileName e FileCache', () => {
  it('slug sem acento', () => {
    expect(officialFileName(snapshotWith(1), 1, 'pdf')).toBe('resultado-copa-verao-etapa-2-mx2-2026-12-14-rev1.pdf');
    expect(officialFileName(snapshotWith(1), 3, 'xlsx')).toBe('resultado-copa-verao-etapa-2-mx2-2026-12-14-rev3.xlsx');
  });

  it('LRU: guarda até o limite e descarta o menos usado', () => {
    const cache = new FileCache(2);
    cache.set('a', Buffer.from('a'));
    cache.set('b', Buffer.from('b'));
    expect(cache.get('a')?.toString()).toBe('a');
    cache.set('c', Buffer.from('c'));
    expect(cache.get('b')).toBeUndefined();
    expect(cache.get('a')?.toString()).toBe('a');
    expect(cache.get('c')?.toString()).toBe('c');
  });
});

// ─── Planilha ───────────────────────────────────────────────────────────────────────────────────

async function readXlsx(buf: Buffer) {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(buf as unknown as ArrayBuffer);
  return wb;
}
const rowValues = (ws: ExcelJS.Worksheet, n: number) => (ws.getRow(n).values as unknown[]).slice(1);

describe('buildOfficialXlsx', () => {
  it('abas, cabeçalho, linha 1 e nada de e-mail ou CPF', async () => {
    const snap = snapshotWith(2);
    snap.heats[1]!.name = 'Final: A/B [*?]\\ com nome muito comprido demais';
    const wb = await readXlsx(await buildOfficialXlsx(snap, REV));
    const names = wb.worksheets.map((w) => w.name);
    expect(names).toEqual(['Bateria 1', 'Final A B com nome muito compri', 'Geral do dia', 'Penalidades']);
    expect(names.every((n) => n.length <= 31)).toBe(true);

    const heat = wb.getWorksheet('Bateria 1')!;
    expect(rowValues(heat, 1)).toEqual(['POS', 'Nº', 'Piloto', 'Equipe', 'Moto', 'Voltas', 'Total (ms)', 'Total', 'Melhor (ms)', 'Melhor', 'Dif.', 'Penalidade (ms)', 'Penalidade', 'Situação', 'Pts']);
    expect(rowValues(heat, 2)).toEqual([1, '14', 'João Ávila', 'Equipe Serra', 'Honda CRF 250F', 10, 735_120, '12:15.120', 72_431, '1:12.431', '-', 0, undefined, 'Classificado', 25]);
    expect(rowValues(heat, 3)).toEqual(expect.arrayContaining(['Bruno Costa', 10_000, '+10 s']));
    expect(heat.getColumn(7).hidden).toBe(true);
    expect(heat.getColumn(9).hidden).toBe(true);
    expect(heat.getColumn(12).hidden).toBe(true);
    expect(rowValues(heat, 4)).toEqual(expect.arrayContaining(['31', 'Carlos Lima', 'DSQ', 0]));

    const day = wb.getWorksheet('Geral do dia')!;
    expect(rowValues(day, 1)).toEqual(['POS', 'Nº', 'Piloto', 'Equipe', 'Moto', 'Bateria 1', snap.heats[1]!.name, 'Total']);
    expect(rowValues(day, 2)).toEqual([1, '14', 'João Ávila', 'Equipe Serra', 'Honda CRF 250F', 25, 25, 50]);
    // Igual ao PDF e à tela: DSQ/NC/DNS no lugar dos pontos (não um 0 que parece classificado).
    expect(rowValues(day, 4)).toEqual([undefined, '31', 'Carlos Lima', undefined, 'KTM 250 SX-F', 'DSQ', 'DSQ', 0]);

    const pen = wb.getWorksheet('Penalidades')!;
    expect(rowValues(pen, 1)).toEqual(['Bateria', 'Nº', 'Piloto', 'Tipo', 'Penalidade (ms)', 'Penalidade', 'Motivo', 'Registrado em']);
    expect(rowValues(pen, 2)).toEqual(['Bateria 1', '22', 'Bruno Costa', 'Penalidade', 10_000, '+10 s', REASON, '14/12/2026 10:25']);
    // A planilha (só do organizador) mantém todas as correções, inclusive o desfazer.
    expect(rowValues(pen, 5)).toEqual(expect.arrayContaining(['Lançamento desfeito', UNDO_REASON]));

    for (const ws of wb.worksheets) {
      const header = rowValues(ws, 1).join('|');
      expect(header).not.toMatch(/e-?mail|cpf|telefone|nascimento/i);
    }
  });
});

// ─── Rotas ──────────────────────────────────────────────────────────────────────────────────────

describe('rotas', () => {
  let db: PrismaClient;
  let app: Awaited<ReturnType<typeof integrationApp>>;
  let org: Awaited<ReturnType<typeof actingAs>>;
  let seq = 0;
  const now = new Date('2027-03-13T18:00:00Z');
  const T0 = Date.parse('2027-03-13T15:00:00Z');
  const DAY = '2027-03-13';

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
    app = await integrationApp(db, {}, { now: () => now, liveOptions: { cacheTtlMs: 0 } });
    org = await actingAs(app, db, 'ORGANIZER');
  });

  const uuid = () => `019a8f00-0000-7000-8000-${String(++seq).padStart(12, '0')}`;

  async function setup() {
    const ev = (await org('POST', '/api/events', { name: 'Copa Verão – Etapa 2', startDate: DAY, endDate: DAY, venue: 'Pista', city: 'Lages', state: 'SC' })).json();
    await db.event.update({ where: { id: ev.id }, data: { status: 'PUBLISHED' } });
    const cat = (await org('POST', '/api/categories', { name: 'MX2' })).json();
    const ec = (await org('POST', `/api/events/${ev.id}/categories`, { categoryId: cat.id, modality: 'MOTOCROSS', entryFeeCents: 15000 })).json();
    await org('PUT', `/api/events/${ev.id}/categories/${ec.id}/rules`, { config: MOTOCROSS_TEMPLATE });
    const version = await db.raceConfigVersion.findFirstOrThrow({ where: { eventCategoryId: ec.id } });
    const heat = (await org('POST', `/api/events/${ev.id}/heats`, { name: 'Bateria 1', eventCategoryIds: [ec.id] })).json();
    await db.heat.update({ where: { id: heat.id }, data: { scheduledAt: new Date(T0) } });
    const pilot = await createUser(db, { email: 'piloto@mxpro.test', role: 'PILOT', name: 'João Ávila' });
    const reg = await db.registration.create({
      data: { eventId: ev.id, eventCategoryId: ec.id, pilotId: pilot.id, raceNumber: '14', bike: 'Honda CRF 250F', entryFeeCents: 15000, status: 'CONFIRMED', confirmedAt: now },
    });
    await db.gridPosition.create({ data: { heatId: heat.id, registrationId: reg.id, position: 1 } });
    const tk = await createUser(db, { email: 'tk@mxpro.test', role: 'TIMEKEEPER' });
    const put = async (type: TimingEventInput['type'], at: number, registrationId: string | null, payload: object = {}) => {
      await db.timingEvent.create({
        data: { id: uuid(), heatId: heat.id, registrationId, type, deviceTimestamp: new Date(at), source: 'MANUAL', deviceId: 'tablet-1', createdById: tk.id, payload },
      });
    };
    await put('HEAT_START', T0, null, { configVersionIds: [version.id] });
    await put('LAP_PASS', T0 + 60_000, reg.id);
    await put('LAP_PASS', T0 + 120_000, reg.id);
    await put('FINISH_FLAG', T0 + 125_000, null);
    await db.heat.update({ where: { id: heat.id }, data: { status: 'FINISHED' } });
    const official = (await org('POST', `/api/events/${ev.id}/results/${ec.id}/${DAY}/officialize`)).json();
    return { ev, cat, ec, official };
  }
  type S = Awaited<ReturnType<typeof setup>>;
  const publicPdf = (s: S, day = DAY) => app.inject({ method: 'GET', url: `/api/public/live/events/${s.ev.id}/official/${s.cat.id}/${day}.pdf` });
  const reopen = (s: S) => org('POST', `/api/events/${s.ev.id}/official-results/${s.official.id}/reopen`, { reason: 'Recurso aceito pela direção de prova' });

  it('pública: 200 com o PDF da revisão vigente e 404 depois de reabrir', async () => {
    const s = await setup();
    const res = await publicPdf(s);
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toBe('application/pdf');
    expect(res.headers['content-disposition']).toBe('attachment; filename="resultado-copa-verao-etapa-2-mx2-2027-03-13-rev1.pdf"');
    expect(res.headers['cache-control']).toBe('public, max-age=30');
    expect(res.rawPayload.subarray(0, 5).toString('latin1')).toBe('%PDF-');

    expect((await reopen(s)).statusCode).toBe(200);
    const after = await publicPdf(s);
    expect(after.statusCode).toBe(404);
    expect(after.json()).toEqual({ code: 'OFFICIAL_NOT_FOUND', message: 'Resultado oficial não encontrado.' });
  });

  it('pública: dia inválido 400 e categoria de outro evento 404', async () => {
    const s = await setup();
    expect((await publicPdf(s, '2027-02-30')).statusCode).toBe(400);
    const other = await app.inject({ method: 'GET', url: `/api/public/live/events/${s.ev.id}/official/019a8f00-0000-7000-8000-999999999999/${DAY}.pdf` });
    expect(other.statusCode).toBe(404);
    expect(other.json().code).toBe('OFFICIAL_NOT_FOUND');
  });

  it('organizador: .xlsx 200 e .pdf da revisão reaberta 200; SECRETARY 403', async () => {
    const s = await setup();
    const xlsx = await org('GET', `/api/events/${s.ev.id}/official-results/${s.official.id}.xlsx`);
    expect(xlsx.statusCode).toBe(200);
    expect(xlsx.headers['content-type']).toBe('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    expect(xlsx.headers['content-disposition']).toBe('attachment; filename="resultado-copa-verao-etapa-2-mx2-2027-03-13-rev1.xlsx"');
    const wb = await readXlsx(xlsx.rawPayload);
    expect(rowValues(wb.getWorksheet('Bateria 1')!, 2)).toEqual(expect.arrayContaining(['14', 'João Ávila', 'Honda CRF 250F']));

    await reopen(s);
    const pdf = await org('GET', `/api/events/${s.ev.id}/official-results/${s.official.id}.pdf`);
    expect(pdf.statusCode).toBe(200);
    expect(pdf.headers['content-type']).toBe('application/pdf');
    expect(pdf.rawPayload.subarray(0, 5).toString('latin1')).toBe('%PDF-');

    const secretary = await actingAs(app, db, 'SECRETARY');
    expect((await secretary('GET', `/api/events/${s.ev.id}/official-results/${s.official.id}.xlsx`)).statusCode).toBe(403);
    expect((await secretary('GET', `/api/events/${s.ev.id}/official-results/${s.official.id}.pdf`)).statusCode).toBe(403);
  });

  it('pública: evento em rascunho → 404 EVENT_NOT_FOUND', async () => {
    const s = await setup();
    await db.event.update({ where: { id: s.ev.id }, data: { status: 'DRAFT' } });
    const res = await publicPdf(s);
    expect(res.statusCode).toBe(404);
    expect(res.json()).toEqual({ code: 'EVENT_NOT_FOUND', message: 'Evento não encontrado.' });
  });

  it('logo fora do ar: pedidos simultâneos geram uma vez, o PDF fica no cache e a falha é lembrada', async () => {
    const s = await setup();
    await db.settings.create({ data: { id: 1, brandName: 'Moto Clube Serra', primaryColor: '#E8590C', logoUrl: `https://logo.test/${s.official.id}.png` } });
    const fetcher = vi.fn(async () => response('fora do ar', 'text/html', 503));
    const render = vi.fn(renderPdf);
    const get = () => officialFile(db, s.ev.id, s.official.id, 'pdf', { fetcher, render });

    const [a, b] = await Promise.all([get(), get()]);
    expect(a.body.subarray(0, 5).toString('latin1')).toBe('%PDF-');
    expect(b.body).toBe(a.body);
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(render).toHaveBeenCalledTimes(1);

    // Segundo pedido depois da falha: sai do cache, sem logo nem nova geração.
    expect((await get()).body).toBe(a.body);
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(render).toHaveBeenCalledTimes(1);

    // Reabrir muda a marca d'água (nova geração), mas o logo que falhou não é buscado de novo.
    await reopen(s);
    expect((await get()).body).not.toBe(a.body);
    expect(render).toHaveBeenCalledTimes(2);
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it('logo que volta depois da falha: passados 5 min o PDF é gerado de novo, agora com o logo', async () => {
    const s = await setup();
    await db.settings.create({ data: { id: 1, brandName: 'Moto Clube Serra', primaryColor: '#E8590C', logoUrl: `https://logo.test/${s.official.id}.png` } });
    let up = false;
    const fetcher = vi.fn(async () => (up ? response(SVG_LOGO, 'image/svg+xml') : response('fora do ar', 'text/html', 503)));
    const render = vi.fn(renderPdf);
    const get = () => officialFile(db, s.ev.id, s.official.id, 'pdf', { fetcher, render });

    const without = await get();
    expect(render).toHaveBeenCalledTimes(1);
    up = true;
    // Dentro dos 5 min a falha ainda é lembrada: o mesmo PDF sem logo, sem nova busca.
    expect((await get()).body).toBe(without.body);
    expect(fetcher).toHaveBeenCalledTimes(1);

    const later = Date.now() + 5 * 60_000 + 1;
    const clock = vi.spyOn(Date, 'now').mockReturnValue(later);
    try {
      const withLogo = await get();
      expect(fetcher).toHaveBeenCalledTimes(2);
      expect(render).toHaveBeenCalledTimes(2);
      expect(withLogo.body).not.toBe(without.body);
      // E o PDF com logo fica no cache.
      expect((await get()).body).toBe(withLogo.body);
      expect(render).toHaveBeenCalledTimes(2);
    } finally {
      clock.mockRestore();
    }
  });

  it('organizador: revisão de outro evento → 404 OFFICIAL_NOT_FOUND', async () => {
    const s = await setup();
    const other = (await org('POST', '/api/events', { name: 'Outro', startDate: DAY, endDate: DAY, venue: 'Pista', city: 'Lages', state: 'SC' })).json();
    const res = await org('GET', `/api/events/${other.id}/official-results/${s.official.id}.pdf`);
    expect(res.statusCode).toBe(404);
    expect(res.json()).toEqual({ code: 'OFFICIAL_NOT_FOUND', message: 'Resultado oficial não encontrado.' });
  });
});
