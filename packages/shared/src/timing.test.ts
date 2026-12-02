import { describe, expect, it } from 'vitest';
import { sameRaceNumber } from './race-number.js';
import { TIMING_BATCH_MAX, timingBatchSchema, timingEventSchema } from './timing.js';

const UUID = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

const LAP = {
  id: UUID(1),
  heatId: UUID(2),
  registrationId: UUID(3),
  type: 'LAP_PASS',
  deviceTimestamp: 1_800_000_000_000,
  source: 'MANUAL',
  deviceId: 'tablet-1',
  createdById: UUID(4),
  payload: {},
};

describe('timingEventSchema', () => {
  it('aceita um LAP_PASS válido', () => {
    expect(timingEventSchema.safeParse(LAP).success).toBe(true);
  });

  it('recusa PENALTY sem penaltyMs', () => {
    expect(timingEventSchema.safeParse({ ...LAP, type: 'PENALTY' }).success).toBe(false);
    expect(timingEventSchema.safeParse({ ...LAP, type: 'PENALTY', payload: { penaltyMs: 10_000 } }).success).toBe(true);
  });

  it('recusa UNDO sem undoneEventId', () => {
    expect(timingEventSchema.safeParse({ ...LAP, type: 'UNDO' }).success).toBe(false);
    expect(timingEventSchema.safeParse({ ...LAP, type: 'UNDO', payload: { undoneEventId: UUID(9) } }).success).toBe(true);
  });

  it('recusa deviceTimestamp fracionário', () => {
    expect(timingEventSchema.safeParse({ ...LAP, deviceTimestamp: 1.5 }).success).toBe(false);
  });

  it('recusa deviceTimestamp depois de 31/12/9999 (o banco não guarda ano de 5 dígitos)', () => {
    const max = Date.UTC(9999, 11, 31, 23, 59, 59, 999);
    expect(timingEventSchema.safeParse({ ...LAP, deviceTimestamp: max }).success).toBe(true);
    expect(timingEventSchema.safeParse({ ...LAP, deviceTimestamp: max + 1 }).success).toBe(false);
    expect(timingEventSchema.safeParse({ ...LAP, deviceTimestamp: 8_640_000_000_000_000 }).success).toBe(false);
  });

  it('aceita LAP_PASS sem inscrição se trouxer o número de largada', () => {
    expect(timingEventSchema.safeParse({ ...LAP, registrationId: null, payload: { raceNumber: '77' } }).success).toBe(true);
  });

  it('recusa LAP_PASS sem inscrição e sem número', () => {
    expect(timingEventSchema.safeParse({ ...LAP, registrationId: null }).success).toBe(false);
  });

  it('aceita HEAT_START e FINISH_FLAG sem inscrição', () => {
    expect(timingEventSchema.safeParse({ ...LAP, type: 'HEAT_START', registrationId: null }).success).toBe(true);
    expect(timingEventSchema.safeParse({ ...LAP, type: 'FINISH_FLAG', registrationId: null }).success).toBe(true);
  });

  it('aceita UNDO sem inscrição (desfazer HEAT_START ou FINISH_FLAG)', () => {
    expect(timingEventSchema.safeParse({ ...LAP, type: 'UNDO', registrationId: null, payload: { undoneEventId: UUID(9) } }).success).toBe(true);
  });

  it('LINK exige inscrição, linkedEventIds e motivo', () => {
    const link = { ...LAP, type: 'LINK', payload: { linkedEventIds: [UUID(9)], reason: 'Era o 27' } };
    expect(timingEventSchema.safeParse(link).success).toBe(true);
    expect(timingEventSchema.safeParse({ ...link, registrationId: null }).success).toBe(false);
    expect(timingEventSchema.safeParse({ ...link, payload: { reason: 'Era o 27' } }).success).toBe(false);
    expect(timingEventSchema.safeParse({ ...link, payload: { linkedEventIds: [UUID(9)] } }).success).toBe(false);
    expect(timingEventSchema.safeParse({ ...link, payload: { linkedEventIds: [], reason: 'x' } }).success).toBe(false);
  });

  it('recusa raceNumber não numérico', () => {
    expect(timingEventSchema.safeParse({ ...LAP, registrationId: null, payload: { raceNumber: '7a' } }).success).toBe(false);
  });
});

describe('timingBatchSchema', () => {
  it('aceita lote no limite e recusa 201 eventos', () => {
    const mk = (n: number) => ({ events: Array.from({ length: n }, (_, i) => ({ ...LAP, id: UUID(100 + i) })) });
    expect(timingBatchSchema.safeParse(mk(TIMING_BATCH_MAX)).success).toBe(true);
    expect(timingBatchSchema.safeParse(mk(TIMING_BATCH_MAX + 1)).success).toBe(false);
    expect(timingBatchSchema.safeParse(mk(0)).success).toBe(false);
  });
});

describe('sameRaceNumber (nº digitado fora da lista)', () => {
  it('ignora zeros à esquerda quando os dois lados só têm dígitos', () => {
    expect(sameRaceNumber('5', '05')).toBe(true);
    expect(sameRaceNumber('05', '5')).toBe(true);
    expect(sameRaceNumber('005', '5')).toBe(true);
    expect(sameRaceNumber('0', '00')).toBe(true);
  });

  it('"5" não casa com "50" nem com outro número', () => {
    expect(sameRaceNumber('5', '50')).toBe(false);
    expect(sameRaceNumber('50', '5')).toBe(false);
    expect(sameRaceNumber('05', '50')).toBe(false);
  });

  it('formato que não é só dígitos compara exatamente', () => {
    expect(sameRaceNumber('5A', '5A')).toBe(true);
    expect(sameRaceNumber('05A', '5A')).toBe(false);
    expect(sameRaceNumber('5', ' 5')).toBe(false);
  });
});
