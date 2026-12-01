import type { Prisma } from '@mxpro/db';
import type { TimingWarning } from '@mxpro/shared';

/**
 * Gancho chamado dentro da transação de recebimento de lançamentos. A Task 6 passa a mover a bateria
 * para "em andamento"/"finalizada" e a auditar; por enquanto não faz nada.
 */
export async function applyHeatStatus(_tx: Prisma.TransactionClient, _heatId: string, _userId: string): Promise<TimingWarning[]> {
  return [];
}
