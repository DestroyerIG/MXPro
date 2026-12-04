import { describe, expect, it } from 'vitest';
import { championshipRulesSchema } from './championship.js';

describe('championshipRulesSchema', () => {
  it('aceita as regras padrão e os limites', () => {
    expect(championshipRulesSchema.safeParse({ discardCount: 0, tiebreak: 'COUNTBACK' }).success).toBe(true);
    expect(championshipRulesSchema.safeParse({ discardCount: 20, tiebreak: 'LAST_STAGE' }).success).toBe(true);
  });

  it.each([21, -1, 1.5])('recusa discardCount %s com mensagem em português', (discardCount) => {
    const r = championshipRulesSchema.safeParse({ discardCount, tiebreak: 'COUNTBACK' });
    expect(r.success).toBe(false);
    if (!r.success) expect(['Use de 0 a 20.', 'Use um número inteiro.']).toContain(r.error.issues[0]?.message);
  });

  it('recusa critério de desempate desconhecido', () => {
    const r = championshipRulesSchema.safeParse({ discardCount: 0, tiebreak: 'X' });
    expect(r.success).toBe(false);
    if (!r.success) expect(r.error.issues[0]?.message).toBe('Escolha um critério de desempate válido.');
  });
});
