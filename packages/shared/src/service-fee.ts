/**
 * Taxa do Mercado Pago repassada ao piloto (pedido do contratante, 09/12/2026).
 *
 * O Mercado Pago cobra percentual + fixo sobre o valor TOTAL pago (com a taxa dentro). Para o organizador
 * receber exatamente o valor da inscrição, a taxa é calculada "por dentro":
 *   total = (valor + fixo) ÷ (1 − percentual), arredondado para cima (centavo inteiro).
 * Tudo em inteiros: percentual em centésimos de ponto percentual (99 = 0,99%), dinheiro em centavos.
 * Só vale no modo Mercado Pago: no Pix manual não há taxa.
 */

/** Percentual máximo aceito na configuração (20%): acima disso é quase certamente erro de digitação. */
export const MAX_SERVICE_FEE_PERCENT_BP = 2000;
/** Valor fixo máximo aceito (R$ 100,00). */
export const MAX_SERVICE_FEE_FIXED_CENTS = 10_000;

export interface ServiceFee {
  /** Centésimos de ponto percentual: 99 = 0,99%. */
  percentBp: number;
  fixedCents: number;
}

export const NO_SERVICE_FEE: ServiceFee = { percentBp: 0, fixedCents: 0 };

export const hasServiceFee = (fee: ServiceFee): boolean => fee.percentBp > 0 || fee.fixedCents > 0;

/** Taxa a somar ao valor (centavos). Valor zero (gratuito) não tem taxa. */
export function serviceFeeCents(amountCents: number, fee: ServiceFee): number {
  if (amountCents <= 0 || !hasServiceFee(fee)) return 0;
  const net = 10_000 - fee.percentBp;
  // Teto inteiro de (valor + fixo) × 10000 ÷ (10000 − bp), sem float.
  const total = Math.floor(((amountCents + fee.fixedCents) * 10_000 + net - 1) / net);
  return total - amountCents;
}

/** "0,99%" a partir dos centésimos de ponto (99). */
export function formatPercentBp(bp: number): string {
  const whole = Math.trunc(bp / 100);
  const rest = bp % 100;
  return rest === 0 ? `${whole}%` : `${whole},${String(rest).padStart(2, '0').replace(/0$/, '')}%`;
}
