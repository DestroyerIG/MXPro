import type { LiveGap, LiveRowStatus, OfficialCorrectionKind } from '@mxpro/shared';

/**
 * Formatação dos tempos no PDF e na planilha. Repete as regras de `apps/web/src/app/shared/format/race-time.ts`
 * (mesmo texto na tela e no papel): ms inteiros só viram texto aqui, na saída.
 */

/** "1:12.431": minutos, segundos e milésimos (sem arredondar). */
export function msToDisplay(ms: number, decimals: 1 | 3 = 3): string {
  const minutes = Math.floor(ms / 60_000);
  const seconds = Math.floor((ms % 60_000) / 1000);
  const millis = ms % 1000;
  const fraction = decimals === 3 ? String(millis).padStart(3, '0') : String(Math.floor(millis / 100));
  return `${minutes}:${String(seconds).padStart(2, '0')}.${fraction}`;
}

/** Minuto do dia (0–1439) como "HH:mm" (passagem de CH). */
export function minuteToHHmm(minute: number): string {
  return `${String(Math.floor(minute / 60)).padStart(2, '0')}:${String(minute % 60).padStart(2, '0')}`;
}

/**
 * Penalidade dos CH: "+0:30", "+2:00"; "-" quando zero. Os milésimos só aparecem se houver (penalidade por
 * minuto configurada fora de segundos inteiros), para a soma bater com o total.
 */
export function chPenaltyText(ms: number): string {
  if (ms === 0) return '-';
  const base = `+${Math.floor(ms / 60_000)}:${String(Math.floor((ms % 60_000) / 1000)).padStart(2, '0')}`;
  return ms % 1000 === 0 ? base : `${base}.${String(ms % 1000).padStart(3, '0')}`;
}

/** Situação de uma linha do Enduro, como na grade. */
export const ENDURO_STATUS_LABEL: Record<'FINISHED' | 'INCOMPLETE' | 'OUT_OF_TIME', string> = {
  FINISHED: 'Classificado',
  INCOMPLETE: 'Não completou',
  OUT_OF_TIME: 'Fora do tempo máximo',
};

/** Penalidade: "+10 s", "+2,5 s". */
export function formatPenalty(ms: number): string {
  const s = ms / 1000;
  return `+${Number.isInteger(s) ? s : s.toFixed(1).replace('.', ',')} s`;
}

/** Diferença para o líder: "-" (líder ou sem diferença), "+2.8" (décimo truncado) ou "+1 volta". */
export function gapText(gap: LiveGap | null): string {
  if (gap === null || gap.type === 'LEADER') return '-';
  if (gap.type === 'LAPS') return `+${gap.laps} ${gap.laps === 1 ? 'volta' : 'voltas'}`;
  const tenths = Math.floor(gap.ms / 100);
  if (gap.ms >= 60_000) return `+${msToDisplay(tenths * 100, 1)}`;
  return `+${Math.floor(tenths / 10)}.${tenths % 10}`;
}

const STATUS_CODE: Record<LiveRowStatus, string | null> = { CLASSIFIED: null, NOT_CLASSIFIED: 'NC', DNS: 'DNS', DSQ: 'DSQ' };

/** Coluna POS: a posição, ou DSQ/NC/DNS no lugar dela (igual à tela). */
export function positionText(position: number | null, status: LiveRowStatus): string {
  return STATUS_CODE[status] ?? (position === null ? '-' : String(position));
}

/**
 * Célula de uma bateria na geral do dia: os pontos de quem foi classificado (número, para a planilha somar),
 * DSQ/NC/DNS no lugar dos outros e null se o piloto não correu aquela bateria. Igual à tela e ao público.
 */
export function dayCellValue(cell: { status: LiveRowStatus; position: number | null; points: number } | null): number | string | null {
  if (cell === null) return null;
  return cell.status === 'CLASSIFIED' ? cell.points : positionText(cell.position, cell.status);
}

/** "dd/mm/aaaa hh:mm" no fuso do evento. */
export function dateTimeText(at: number, timeZone: string): string {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('pt-BR', { timeZone, day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
      .formatToParts(at)
      .map((p) => [p.type, p.value]),
  );
  return `${parts['day']}/${parts['month']}/${parts['year']} ${parts['hour']}:${parts['minute']}`;
}

/** "AAAA-MM-DD" → "dd/mm/aaaa" (o dia já é o dia local do evento). */
export function dayText(day: string): string {
  const [y, m, d] = day.split('-');
  return `${d}/${m}/${y}`;
}

/** Tipo da correção, como aparece na seção de penalidades do PDF e na aba "Penalidades". */
export const CORRECTION_LABEL: Record<OfficialCorrectionKind, string> = {
  PENALTY: 'Penalidade',
  DSQ: 'Desclassificação',
  UNDO: 'Lançamento desfeito',
  LINK: 'Passagem vinculada',
  DISCARD: 'Passagem descartada',
};
