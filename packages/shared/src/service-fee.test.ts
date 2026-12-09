import { describe, expect, it } from 'vitest';
import { formatPercentBp, serviceFeeCents } from './service-fee.js';

/** O que o organizador recebe depois de o Mercado Pago descontar percentual (arredondado) + fixo. */
const organizerGets = (total: number, percentBp: number, fixedCents: number) => total - Math.round((total * percentBp) / 10_000) - fixedCents;

describe('taxa do Mercado Pago por dentro', () => {
  it('R$ 150 com 0,99%: piloto paga R$ 151,50', () => {
    expect(serviceFeeCents(15_000, { percentBp: 99, fixedCents: 0 })).toBe(150);
  });

  it('percentual + fixo: (150 + 1) ÷ (1 − 4,98%)', () => {
    // 15100 / 0.9502 = 15891.39… → 15892
    expect(serviceFeeCents(15_000, { percentBp: 498, fixedCents: 100 })).toBe(892);
  });

  it('só fixo: soma exatamente o fixo', () => {
    expect(serviceFeeCents(15_000, { percentBp: 0, fixedCents: 250 })).toBe(250);
  });

  it('sem taxa configurada ou inscrição gratuita: zero', () => {
    expect(serviceFeeCents(15_000, { percentBp: 0, fixedCents: 0 })).toBe(0);
    expect(serviceFeeCents(0, { percentBp: 99, fixedCents: 100 })).toBe(0);
  });

  it('o organizador nunca recebe menos que o valor da inscrição', () => {
    for (const amount of [1, 99, 1_000, 5_000, 12_345, 15_000, 20_000, 99_999]) {
      for (const [bp, fixed] of [[99, 0], [199, 0], [498, 100], [2000, 10_000], [1, 1]] as const) {
        const total = amount + serviceFeeCents(amount, { percentBp: bp, fixedCents: fixed });
        expect(organizerGets(total, bp, fixed)).toBeGreaterThanOrEqual(amount);
        // E não cobra mais que 1 centavo além do necessário.
        expect(organizerGets(total - 1, bp, fixed)).toBeLessThanOrEqual(amount);
      }
    }
  });
});

describe('formatPercentBp', () => {
  it('formata em pt-BR', () => {
    expect(formatPercentBp(99)).toBe('0,99%');
    expect(formatPercentBp(150)).toBe('1,5%');
    expect(formatPercentBp(200)).toBe('2%');
    expect(formatPercentBp(5)).toBe('0,05%');
  });
});
