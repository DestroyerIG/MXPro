import type { LiveDayRowDto, LiveGap, LiveRowDto } from '@mxpro/shared';
import { formatGap, formatPenalty, longTimeDisplay } from '../../shared/format/race-time';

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

/** Linha do Enduro pronta para exibir (página pública e telão). */
export interface EnduroRowView {
  position: number | null;
  /** Posição, ou NC (não completou) / FT (fora do tempo máximo). */
  pos: string;
  raceNumber: string;
  displayName: string;
  team: string | null;
  specials: string[];
  /** Penalidade dos CH ("+1:30.000") ou "-" sem penalidade. */
  chPenalty: string;
  total: string;
  gap: string;
}

/** Legenda das siglas da coluna POS do Enduro. */
export const ENDURO_LEGEND = 'NC = não completou • FT = fora do tempo máximo';

/** Linha do Enduro: o cálculo vem do servidor (motor de regras), aqui só vira texto. */
export function enduroRowView(row: LiveDayRowDto): EnduroRowView {
  const e = row.enduro;
  const finished = e?.status === 'FINISHED';
  let pos = row.position === null ? '-' : String(row.position);
  if (e?.status === 'INCOMPLETE') pos = 'NC';
  else if (e?.status === 'OUT_OF_TIME') pos = 'FT';
  return {
    position: finished ? row.position : null,
    pos,
    raceNumber: row.raceNumber,
    displayName: row.displayName,
    team: row.team,
    specials: (e?.specials ?? []).map((ms) => (ms === null ? '-' : longTimeDisplay(ms))),
    chPenalty: e && e.chPenaltyMs > 0 ? formatPenalty(e.chPenaltyMs) : '-',
    total: finished && e.totalMs !== null ? longTimeDisplay(e.totalMs) : '-',
    gap: finished && e.gapMs ? formatGap({ kind: 'time', ms: e.gapMs }) : '-',
  };
}
