import type { LiveGap, LiveRowDto } from '@mxpro/shared';
import { formatGap } from '../../shared/format/race-time';

/**
 * A classificação chega PRONTA do servidor (motor de regras, docs/arquitetura.md §5.4): o front só exibe.
 * Os contratos (`LiveHeatDto`, `LiveRowDto`…) ficam em `packages/shared/src/live.ts`, importados com
 * `import type` para o bundle do ao vivo não levar o Zod.
 */
export interface LiveRowView extends LiveRowDto {
  /** Subiu de posição na última atualização (a linha pisca rapidamente). */
  movedUp: boolean;
}

/**
 * Marca quem subiu de posição entre duas classificações da mesma categoria (comparando pelo nº de largada).
 * Quem não tinha posição antes ou não tem agora (DSQ/NC/DNS), ou acabou de aparecer, não "subiu".
 */
export function withMovement(prev: readonly LiveRowDto[] | null, next: readonly LiveRowDto[]): LiveRowView[] {
  const before = new Map((prev ?? []).map((r) => [r.raceNumber, r.position]));
  return next.map((r) => {
    const was = before.get(r.raceNumber);
    return { ...r, movedUp: was !== undefined && was !== null && r.position !== null && r.position < was };
  });
}

/** Diferença no formato do servidor → texto ("-", "+2.8", "+1 volta"). */
export function gapText(gap: LiveGap | null): string {
  if (gap === null || gap.type === 'LEADER') return '-';
  return gap.type === 'LAPS' ? formatGap({ kind: 'laps', laps: gap.laps }) : formatGap({ kind: 'time', ms: gap.ms });
}

const STATUS_CODE: Record<LiveRowDto['status'], string | null> = {
  CLASSIFIED: null,
  NOT_CLASSIFIED: 'NC',
  DNS: 'DNS',
  DSQ: 'DSQ',
};

/** Coluna POS: a posição, ou DSQ/NC/DNS no lugar dela (quem não foi classificado não tem número). */
export function positionText(row: Pick<LiveRowDto, 'position' | 'status'>): string {
  return STATUS_CODE[row.status] ?? (row.position === null ? '-' : String(row.position));
}
