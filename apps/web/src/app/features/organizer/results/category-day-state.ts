import type { CategoryDaySummaryDto } from '@mxpro/shared';
import type { StatusTone } from '../../../shared/ui/status-badge/status-badge';

/** Estado da categoria no dia, na linguagem da tela (a API manda PENDING | READY | OFFICIAL). */
export function stateBadge(s: CategoryDaySummaryDto): { label: string; tone: StatusTone } {
  if (s.state === 'OFFICIAL') return { label: `Oficial · Rev. ${s.current?.revision ?? 1}`, tone: 'ok' };
  if (s.state === 'READY') return { label: 'Pronta para oficializar', tone: 'brand' };
  return { label: 'Aguardando baterias', tone: 'idle' };
}
