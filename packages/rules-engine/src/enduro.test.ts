import { describe, expect, it } from 'vitest';
import type { z } from 'zod';
import { ENDURO_TEMPLATE, type EnduroConfigV1 } from './config.js';
import { enduroConfigSchema, raceConfigSchema } from './config.schema.js';
import { type EnduroEntry, computeEnduroDay } from './enduro.js';

const cfg = (over: Partial<EnduroConfigV1> = {}): EnduroConfigV1 => ({
  ...ENDURO_TEMPLATE,
  specials: [
    { key: 'es_aaaaaaa1', name: 'ES1' },
    { key: 'es_aaaaaaa2', name: 'ES2' },
  ],
  ...over,
});
const entry = (id: string, raceNumber: string, t1?: number, t2?: number): EnduroEntry => ({
  registrationId: id,
  raceNumber,
  times: { ...(t1 === undefined ? {} : { es_aaaaaaa1: t1 }), ...(t2 === undefined ? {} : { es_aaaaaaa2: t2 }) },
});

describe('computeEnduroDay', () => {
  it('soma e ordena: posições, diferença para o líder e pontos', () => {
    const rows = computeEnduroDay(cfg(), [entry('c', '3', 130_000, 130_000), entry('a', '1', 100_000, 100_000), entry('b', '2', 110_000, 105_000)]);
    expect(rows.map((r) => [r.registrationId, r.position, r.totalMs, r.gapMs, r.points])).toEqual([
      ['a', 1, 200_000, null, 25],
      ['b', 2, 215_000, 15_000, 22],
      ['c', 3, 260_000, 60_000, 20],
    ]);
    expect(rows[0]!.specials).toEqual([100_000, 100_000]);
    expect(rows[0]!.status).toBe('FINISHED');
  });

  it('empate com BEST_SPECIAL: vence a menor especial; tudo igual divide a posição (1, 1, 3)', () => {
    const rows = computeEnduroDay(cfg(), [entry('a', '1', 100_000, 120_000), entry('b', '2', 110_000, 110_000), entry('c', '3', 120_000, 100_000), entry('d', '4', 130_000, 130_000)]);
    // a, b e c somam 220 s; a e c têm melhor 100 s, depois 120 s: empatam; b tem melhor 110 s e fica atrás
    expect(rows.map((r) => [r.registrationId, r.position])).toEqual([
      ['a', 1],
      ['c', 1],
      ['b', 3],
      ['d', 4],
    ]);
  });

  it('empate com BEST_SPECIAL: se as melhores empatam, compara a segunda melhor', () => {
    const cfg3 = cfg({
      specials: [
        { key: 'es_aaaaaaa1', name: 'ES1' },
        { key: 'es_aaaaaaa2', name: 'ES2' },
        { key: 'es_aaaaaaa3', name: 'ES3' },
      ],
    });
    const mk = (id: string, n: string, a: number, b: number, c: number): EnduroEntry => ({ registrationId: id, raceNumber: n, times: { es_aaaaaaa1: a, es_aaaaaaa2: b, es_aaaaaaa3: c } });
    const rows = computeEnduroDay(cfg3, [mk('x', '1', 100_000, 130_000, 100_000), mk('y', '2', 100_000, 110_000, 120_000)]);
    expect(rows.map((r) => [r.registrationId, r.position])).toEqual([
      ['x', 1], // melhores 100/100 contra 100/110
      ['y', 2],
    ]);
  });

  it('empate com LAST_SPECIAL: vence o melhor na última especial; empatando, olha a penúltima', () => {
    const cfg3 = cfg({
      tiebreak: 'LAST_SPECIAL',
      specials: [
        { key: 'es_aaaaaaa1', name: 'ES1' },
        { key: 'es_aaaaaaa2', name: 'ES2' },
        { key: 'es_aaaaaaa3', name: 'ES3' },
      ],
    });
    const mk = (id: string, n: string, a: number, b: number, c: number): EnduroEntry => ({ registrationId: id, raceNumber: n, times: { es_aaaaaaa1: a, es_aaaaaaa2: b, es_aaaaaaa3: c } });
    const rows = computeEnduroDay(cfg3, [mk('x', '1', 100_000, 110_000, 120_000), mk('y', '2', 120_000, 100_000, 110_000), mk('z', '3', 110_000, 110_000, 110_000), mk('w', '4', 100_000, 120_000, 110_000)]);
    expect(rows.map((r) => [r.registrationId, r.position])).toEqual([
      ['y', 1], // última 110, penúltima 100
      ['z', 2], // última 110, penúltima 110
      ['w', 3], // última 110, penúltima 120
      ['x', 4], // última 120
    ]);
  });

  it('incompleto: sem posição, sem total, 0 ponto; abaixo dos completos, por especiais feitas, soma parcial e nº', () => {
    const rows = computeEnduroDay(cfg(), [entry('i1', '9', 50_000), entry('i2', '8', 40_000), entry('i0', '7'), entry('ok', '1', 100_000, 100_000), entry('i3', '5', 40_000)]);
    expect(rows.map((r) => r.registrationId)).toEqual(['ok', 'i3', 'i2', 'i1', 'i0']);
    const inc = rows.slice(1);
    expect(inc.every((r) => r.status === 'INCOMPLETE' && r.position === null && r.totalMs === null && r.gapMs === null && r.points === 0)).toBe(true);
    expect(rows[4]!.specials).toEqual([null, null]);
    expect(rows[1]!.specials).toEqual([40_000, null]);
  });

  it('especial fora da config é ignorada', () => {
    const e: EnduroEntry = { registrationId: 'a', raceNumber: '1', times: { es_aaaaaaa1: 100_000, es_aaaaaaa2: 100_000, es_removida: 5_000 } };
    expect(computeEnduroDay(cfg(), [e])[0]).toMatchObject({ totalMs: 200_000, specials: [100_000, 100_000] });
  });

  it('a ordem da entrada não muda a saída', () => {
    const list = [entry('a', '1', 100_000, 100_000), entry('b', '2', 100_000, 100_000), entry('c', '3', 90_000), entry('d', '4', 90_000), entry('e', '5', 90_000, 95_000)];
    const base = computeEnduroDay(cfg(), list);
    expect(computeEnduroDay(cfg(), [...list].reverse())).toEqual(base);
    expect(computeEnduroDay(cfg(), [list[3]!, list[0]!, list[4]!, list[2]!, list[1]!])).toEqual(base);
  });
});

function errorsOf(schema: z.ZodType, input: unknown): Record<string, string> {
  const r = schema.safeParse(input);
  return r.success ? {} : Object.fromEntries(r.error.issues.map((i) => [i.path.join('.'), i.message]));
}

describe('schema do Enduro', () => {
  const sp = (n: number) => Array.from({ length: n }, (_, i) => ({ key: `es_${String(i).padStart(8, '0')}`, name: `E${i}` }));

  it('aceita o modelo pronto, também pela união raceConfigSchema', () => {
    expect(enduroConfigSchema.parse(ENDURO_TEMPLATE)).toEqual(ENDURO_TEMPLATE);
    expect(raceConfigSchema.parse(ENDURO_TEMPLATE)).toEqual(ENDURO_TEMPLATE);
  });

  it('recusa 0 e 31 especiais, e aceita 30', () => {
    expect(errorsOf(enduroConfigSchema, { ...ENDURO_TEMPLATE, specials: [] }).specials).toBe('Informe pelo menos 1 especial.');
    expect(errorsOf(enduroConfigSchema, { ...ENDURO_TEMPLATE, specials: sp(31) }).specials).toBe('Use no máximo 30 especiais.');
    expect(enduroConfigSchema.safeParse({ ...ENDURO_TEMPLATE, specials: sp(30) }).success).toBe(true);
  });

  it('recusa chave repetida e nome repetido ignorando maiúsculas', () => {
    const a = { key: 'es_aaaaaaa1', name: 'ES1' };
    expect(errorsOf(enduroConfigSchema, { ...ENDURO_TEMPLATE, specials: [a, { key: 'es_aaaaaaa1', name: 'Outra' }] }).specials).toBe('As chaves das especiais devem ser diferentes.');
    expect(errorsOf(enduroConfigSchema, { ...ENDURO_TEMPLATE, specials: [a, { key: 'es_aaaaaaa2', name: 'es1' }] }).specials).toBe('Os nomes das especiais devem ser diferentes.');
  });

  it('recusa nome vazio ou longo demais, com o caminho do campo', () => {
    expect(errorsOf(raceConfigSchema, { ...ENDURO_TEMPLATE, specials: [{ key: 'es_aaaaaaa1', name: '' }] })['specials.0.name']).toBe('Informe o nome da especial.');
    expect(errorsOf(raceConfigSchema, { ...ENDURO_TEMPLATE, specials: [{ key: 'es_aaaaaaa1', name: 'x'.repeat(21) }] })['specials.0.name']).toBe('Use no máximo 20 caracteres no nome.');
  });

  it('recusa modalidade que não seja MOTOCROSS/ENDURO', () => {
    expect(errorsOf(raceConfigSchema, { ...ENDURO_TEMPLATE, modality: 'CROSS_COUNTRY' })['modality']).toBe('Modalidade não suportada nesta versão.');
    expect(raceConfigSchema.safeParse(null).success).toBe(false);
  });
});

describe('computeEnduroDay com CH', () => {
  const chCfg = (over: Partial<EnduroConfigV1> = {}) =>
    cfg({
      controls: [
        { key: 'ch_aaaaaaa1', name: 'CH1', idealOffsetMinutes: 30 },
        { key: 'ch_aaaaaaa2', name: 'CH2', idealOffsetMinutes: 90 },
      ],
      ...over,
    });
  const withCh = (id: string, raceNumber: string, startMinute: number | null, ch1?: number, ch2?: number, es = 100_000): EnduroEntry => ({
    ...entry(id, raceNumber, es, es),
    startMinute,
    controls: { ...(ch1 === undefined ? {} : { ch_aaaaaaa1: ch1 }), ...(ch2 === undefined ? {} : { ch_aaaaaaa2: ch2 }) },
  });

  it('sem CH na config: igual a hoje, com controls vazio e chPenaltyMs 0', () => {
    const rows = computeEnduroDay(cfg(), [entry('a', '1', 100_000, 100_000)]);
    expect(rows[0]).toMatchObject({ status: 'FINISHED', totalMs: 200_000, controls: [], chPenaltyMs: 0 });
  });

  it('no horário: sem penalidade e desvio 0', () => {
    const [r] = computeEnduroDay(chCfg(), [withCh('a', '1', 600, 630, 690)]);
    expect(r!.controls).toEqual([
      { passage: 630, deviation: 0, penaltyMs: 0 },
      { passage: 690, deviation: 0, penaltyMs: 0 },
    ]);
    expect(r!.totalMs).toBe(200_000);
  });

  it('atraso e adiantamento: penaliza por minuto e soma ao total', () => {
    const [r] = computeEnduroDay(chCfg(), [withCh('a', '1', 600, 632, 689)]);
    expect(r!.controls[0]).toEqual({ passage: 632, deviation: 2, penaltyMs: 60_000 });
    expect(r!.controls[1]).toEqual({ passage: 689, deviation: -1, penaltyMs: 30_000 });
    expect(r!.chPenaltyMs).toBe(90_000);
    expect(r!.totalMs).toBe(290_000);
  });

  it('valores por minuto diferentes para atraso e adiantamento', () => {
    const c = chCfg({ chPenalty: { latePerMinuteMs: 60_000, earlyPerMinuteMs: 10_000, toleranceMinutes: 0, maxLateMinutes: null } });
    const [r] = computeEnduroDay(c, [withCh('a', '1', 600, 631, 688)]);
    expect(r!.controls.map((x) => x!.penaltyMs)).toEqual([60_000, 20_000]);
  });

  it('tolerância: desvio dentro dela não penaliza; acima penaliza só o excedente', () => {
    const c = chCfg({ chPenalty: { latePerMinuteMs: 30_000, earlyPerMinuteMs: 30_000, toleranceMinutes: 1, maxLateMinutes: null } });
    const [r] = computeEnduroDay(c, [withCh('a', '1', 600, 631, 686)]);
    expect(r!.controls[0]).toEqual({ passage: 631, deviation: 1, penaltyMs: 0 });
    expect(r!.controls[1]).toEqual({ passage: 686, deviation: -4, penaltyMs: 90_000 });
  });

  it('o piloto que larga mais tarde tem o ideal deslocado pela sua largada', () => {
    const rows = computeEnduroDay(chCfg(), [withCh('a', '1', 600, 630, 690), withCh('b', '2', 601, 631, 691)]);
    expect(rows.map((r) => r.chPenaltyMs)).toEqual([0, 0]);
  });

  it('atraso máximo estourado: OUT_OF_TIME, sem posição nem pontos, depois dos INCOMPLETE', () => {
    const c = chCfg({ chPenalty: { latePerMinuteMs: 30_000, earlyPerMinuteMs: 30_000, toleranceMinutes: 0, maxLateMinutes: 10 } });
    const rows = computeEnduroDay(c, [withCh('a', '1', 600, 641, 690), withCh('b', '2', 600, 630), withCh('c', '3', 600, 630, 690), withCh('d', '4', 600, 640, 690)]);
    expect(rows.map((r) => [r.registrationId, r.position, r.status, r.points])).toEqual([
      ['c', 1, 'FINISHED', 25],
      ['d', 2, 'FINISHED', 22],
      ['b', null, 'INCOMPLETE', 0],
      ['a', null, 'OUT_OF_TIME', 0],
    ]);
    expect(rows[3]!.totalMs).toBeNull();
    expect(rows[3]!.controls[0]).toEqual({ passage: 641, deviation: 11, penaltyMs: 330_000 });
  });

  it('CH faltando: INCOMPLETE, mantendo o detalhe dos CH digitados', () => {
    const [r] = computeEnduroDay(chCfg(), [withCh('a', '1', 600, 630)]);
    expect(r!.status).toBe('INCOMPLETE');
    expect(r!.controls).toEqual([{ passage: 630, deviation: 0, penaltyMs: 0 }, null]);
  });

  it('sem largada (startMinute null): INCOMPLETE e CH sem detalhe', () => {
    const [r] = computeEnduroDay(chCfg(), [withCh('a', '1', null, 630, 690)]);
    expect(r!.status).toBe('INCOMPLETE');
    expect(r!.controls).toEqual([null, null]);
    expect(r!.chPenaltyMs).toBe(0);
  });

  it('startMinute omitido equivale a null', () => {
    const e = { ...withCh('a', '1', 600, 630, 690) };
    delete e.startMinute;
    expect(computeEnduroDay(chCfg(), [e])[0]!.status).toBe('INCOMPLETE');
  });

  it('CH digitado fora da config é ignorado', () => {
    const e = withCh('a', '1', 600, 630, 690);
    e.controls = { ...e.controls, ch_zzzzzzzz: 5 };
    expect(computeEnduroDay(chCfg(), [e])[0]!.status).toBe('FINISHED');
  });

  it('a penalidade conta no ranking e o desempate compara só as especiais', () => {
    // totais iguais (230 s): a = 200 s de especiais + 30 s de CH; b = 230 s de especiais.
    // O desempate olha só as especiais (melhor especial de a: 100 s < 115 s), então a vence.
    const rows = computeEnduroDay(chCfg(), [withCh('a', '1', 600, 631, 690), { ...entry('b', '2', 115_000, 115_000), startMinute: 600, controls: { ch_aaaaaaa1: 630, ch_aaaaaaa2: 690 } }]);
    expect(rows.map((r) => [r.registrationId, r.totalMs, r.position])).toEqual([
      ['a', 230_000, 1],
      ['b', 230_000, 2],
    ]);
  });
});
