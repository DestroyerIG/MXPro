import { describe, expect, it } from 'vitest';
import { linkBodySchema, penaltyBodySchema, reasonSchema } from './official.js';

const uuid = '0192f0a0-0000-7000-8000-000000000001';

describe('reasonSchema', () => {
  it('recusa motivo curto demais depois do trim', () => {
    const r = reasonSchema.safeParse('  abc ');
    expect(r.success).toBe(false);
    if (!r.success) expect(r.error.issues[0]?.message).toBe('Informe o motivo.');
  });

  it('aceita um motivo válido', () => {
    expect(reasonSchema.safeParse('corte de pista').success).toBe(true);
  });
});

describe('penaltyBodySchema', () => {
  it('recusa penalidade zero e fracionada', () => {
    expect(penaltyBodySchema.safeParse({ registrationId: uuid, penaltyMs: 0, reason: 'corte de pista' }).success).toBe(false);
    expect(penaltyBodySchema.safeParse({ registrationId: uuid, penaltyMs: 1.5, reason: 'corte de pista' }).success).toBe(false);
  });

  it('aceita penalidade inteira positiva', () => {
    expect(penaltyBodySchema.safeParse({ registrationId: uuid, penaltyMs: 10_000, reason: 'corte de pista' }).success).toBe(true);
  });
});

describe('linkBodySchema', () => {
  it('recusa número de largada com letra', () => {
    expect(linkBodySchema.safeParse({ raceNumber: '12a', registrationId: uuid, reason: 'sensor confundiu' }).success).toBe(false);
  });

  it('aceita número só com dígitos', () => {
    expect(linkBodySchema.safeParse({ raceNumber: '12', registrationId: uuid, reason: 'sensor confundiu' }).success).toBe(true);
  });
});
