import { describe, expect, it } from 'vitest';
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

  it('recusa deviceTimestamp acima do limite de Date (8.64e15)', () => {
    expect(timingEventSchema.safeParse({ ...LAP, deviceTimestamp: 8_640_000_000_000_000 }).success).toBe(true);
    expect(timingEventSchema.safeParse({ ...LAP, deviceTimestamp: 8_640_000_000_000_001 }).success).toBe(false);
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
