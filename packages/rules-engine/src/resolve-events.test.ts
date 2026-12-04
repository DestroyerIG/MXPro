import { beforeEach, describe, expect, it } from 'vitest';
import { MOTOCROSS_TEMPLATE, type MotocrossConfigV1 } from './config.js';
import { type HeatEntryInput, type TimingEventInput, computeHeatResult } from './heat-result.js';
import { resolveTimingEvents } from './resolve-events.js';

const START = 1_800_000_000_000;
const at = (seconds: number) => START + seconds * 1000;

let seq = 0;
beforeEach(() => {
  seq = 0;
});
function ev(type: TimingEventInput['type'], registrationId: string | null, seconds: number, payload?: TimingEventInput['payload']): TimingEventInput {
  return { id: `e${String(++seq).padStart(4, '0')}`, type, registrationId, deviceTimestamp: at(seconds), payload };
}
/** Passagem "fora da lista" (#99, sem inscrição). */
const offList = (seconds: number) => ev('LAP_PASS', null, seconds, { raceNumber: '99' });
const link = (reg: string, seconds: number, ...targets: TimingEventInput[]) =>
  ev('LINK', reg, seconds, { linkedEventIds: targets.map((t) => t.id), reason: 'Número identificado' });
const undo = (target: TimingEventInput, seconds: number) => ev('UNDO', null, seconds, { undoneEventId: target.id });

const CONFIG: MotocrossConfigV1 = { ...MOTOCROSS_TEMPLATE, minLapMs: 45_000, minLeaderLapsPct: 50 };
const ENTRIES: HeatEntryInput[] = ['A', 'B'].map((registrationId) => ({ registrationId, categoryId: 'mx1' }));
const run = (events: TimingEventInput[]) =>
  computeHeatResult({ config: CONFIG, startedAt: START, entries: ENTRIES, events: resolveTimingEvents(events) });
const row = (events: TimingEventInput[], reg: string) => run(events).categories.flatMap((c) => c.rows).find((r) => r.registrationId === reg)!;

describe('resolveTimingEvents', () => {
  it('passagens fora da lista vinculadas a A viram voltas de A', () => {
    const p1 = offList(60);
    const p2 = offList(125);
    const events = [p1, p2, link('A', 200, p1, p2)];
    expect(row(events, 'A').laps).toBe(2);
    expect(row(events, 'B').laps).toBe(0);
  });

  it('sem o vínculo, as passagens fora da lista não contam', () => {
    expect(row([offList(60)], 'A').laps).toBe(0);
  });

  it('vínculo desfeito: as voltas voltam a não contar', () => {
    const p1 = offList(60);
    const l = link('A', 200, p1);
    expect(row([p1, l, undo(l, 210)], 'A').laps).toBe(0);
  });

  it('dois vínculos do mesmo evento: vale o último (A, depois B)', () => {
    const p1 = offList(60);
    const events = [p1, link('A', 200, p1), link('B', 300, p1)];
    expect(row(events, 'A').laps).toBe(0);
    expect(row(events, 'B').laps).toBe(1);
  });

  it('desfazer o último vínculo devolve a passagem ao vínculo anterior', () => {
    const p1 = offList(60);
    const second = link('B', 300, p1);
    const events = [p1, link('A', 200, p1), second, undo(second, 310)];
    expect(row(events, 'A').laps).toBe(1);
    expect(row(events, 'B').laps).toBe(0);
  });

  it('vínculo de id inexistente ignora esse id e vale os demais', () => {
    const p1 = offList(60);
    const ghost: TimingEventInput = { ...link('A', 200, p1), payload: { linkedEventIds: ['nao-existe', p1.id], reason: 'x' } };
    expect(row([p1, ghost], 'A').laps).toBe(1);
  });

  it('passagem vinculada abaixo da volta mínima continua ignorada', () => {
    const p1 = offList(60);
    const p2 = offList(70); // 10 s depois: abaixo de 45 s
    const result = run([p1, p2, link('A', 200, p1, p2)]);
    expect(result.categories[0]!.rows.find((r) => r.registrationId === 'A')!.laps).toBe(1);
    expect(result.ignoredPasses).toMatchObject([{ eventId: p2.id, registrationId: 'A', reason: 'BELOW_MIN_LAP' }]);
  });

  it('penalidade fora da lista vinculada soma no penaltyMs de A', () => {
    const lap = ev('LAP_PASS', 'A', 60);
    const pen = ev('PENALTY', null, 100, { penaltyMs: 10_000, raceNumber: '99' });
    expect(row([lap, pen, link('A', 200, pen)], 'A').penaltyMs).toBe(10_000);
  });

  it('a saída não contém LINK, mantém UNDO e não altera a entrada', () => {
    const p1 = offList(60);
    const l = link('A', 200, p1);
    const u = undo(ev('LAP_PASS', 'A', 61), 300);
    const input = [p1, l, u];
    const out = resolveTimingEvents(input);
    expect(out.some((e) => e.type === 'LINK')).toBe(false);
    expect(out.map((e) => e.id)).toEqual([p1.id, u.id]);
    expect(out[0]!.registrationId).toBe('A');
    expect(p1.registrationId).toBeNull();
  });

  it('é determinística: a ordem de chegada não muda o resultado', () => {
    const p1 = offList(60);
    const events = [p1, link('A', 200, p1), link('B', 300, p1)];
    expect(resolveTimingEvents([...events].reverse())).toEqual(resolveTimingEvents(events));
  });

  it('empate de deviceTimestamp entre vínculos: vale o de maior id', () => {
    const p1 = offList(60);
    const la = link('A', 200, p1);
    const lb = link('B', 200, p1);
    expect(la.id < lb.id).toBe(true);
    expect(resolveTimingEvents([lb, la, p1])[0]!.registrationId).toBe('B');
  });
});
