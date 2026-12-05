/**
 * Funções puras de exibição e entrada dos CH (controles de horário) na grade de tempos do enduro.
 * Não calculam penalidade nem desvio: isso vem pronto da API (`result.controls`, `result.chPenaltyMs`).
 * Aqui só convertemos o horário digitado (hh:mm) para minuto do dia e formatamos os textos da tela.
 */

/** As duas caixas de uma célula de CH, como texto (só dígitos, 2 cada). */
export interface ClockParts {
  hh: string;
  mm: string;
}
export type ClockPart = keyof ClockParts;

/** Máximo de dígitos de cada caixa do CH. */
export const CLOCK_PART_MAX_LENGTH = 2;

/** Resultado da leitura de um horário: minuto do dia (0–1439), `null` = célula vazia (apagar), ou erro para a tela. */
export type ClockResult = { ok: true; minute: number | null } | { ok: false; message: string };

const pad2 = (n: number) => String(n).padStart(2, '0');

/** Minuto do dia (fuso do evento) nas duas caixas: 587 vira 09 : 47. */
export function minuteToClockParts(minute: number): ClockParts {
  return { hh: pad2(Math.floor(minute / 60)), mm: pad2(minute % 60) };
}

/** Minuto do dia como "09:47". */
export function minuteToClockText(minute: number): string {
  const { hh, mm } = minuteToClockParts(minute);
  return `${hh}:${mm}`;
}

/**
 * Caixas → minuto do dia. As duas vazias = apagar. Minuto vazio vale 00 (como nas especiais, caixa vazia é zero);
 * hora vazia com minuto preenchido é erro (00 h quase sempre seria engano). Hora 0–23 e minuto 0–59.
 */
export function clockPartsToMinute({ hh, mm }: ClockParts): ClockResult {
  if (hh === '' && mm === '') return { ok: true, minute: null };
  if (hh === '') return { ok: false, message: 'Informe a hora.' };
  const hours = Number(hh);
  const minutes = mm === '' ? 0 : Number(mm);
  if (!Number.isInteger(hours) || hours > 23) return { ok: false, message: 'Hora inválida: use de 00 a 23.' };
  if (!Number.isInteger(minutes) || minutes > 59) return { ok: false, message: 'Minuto inválido: use de 00 a 59.' };
  return { ok: true, minute: hours * 60 + minutes };
}

/**
 * Texto colado ("09:47", "9h47", "9.47" ou "0947") → caixas já completas com 2 dígitos. Devolve erro quando o
 * texto não tem esse formato ou o horário não existe (25:00, 09:75).
 */
export function parseClockText(text: string): { ok: true; parts: ClockParts } | { ok: false; message: string } {
  const match = /^(\d{1,2})\s*[:hH.]\s*(\d{1,2})$/.exec(text.trim()) ?? /^(\d{2})(\d{2})$/.exec(text.trim());
  if (!match) return { ok: false, message: 'Use o formato hh:mm (ex.: 09:47).' };
  const parts = { hh: match[1].padStart(2, '0'), mm: match[2].padStart(2, '0') };
  const checked = clockPartsToMinute(parts);
  return checked.ok ? { ok: true, parts } : checked;
}

/** Cabeçalho do CH: tempo ideal desde a largada do piloto, "ideal +1:30". */
export function controlIdealText(offsetMinutes: number): string {
  return `ideal +${Math.floor(offsetMinutes / 60)}:${pad2(offsetMinutes % 60)}`;
}

/** Desvio do CH vindo do motor (minutos inteiros): "+2 min" (atraso), "−1 min" (adiantamento) ou "no horário". */
export function controlDeviationText(deviation: number): string {
  if (deviation === 0) return 'no horário';
  return deviation > 0 ? `+${deviation} min` : `−${-deviation} min`;
}

/** Coluna Penal. CH: "+1:30" (m:ss; milésimos só se não forem segundos inteiros). Zero = vazio. */
export function chPenaltyText(ms: number): string {
  if (ms <= 0) return '';
  const minutes = Math.floor(ms / 60_000);
  const seconds = pad2(Math.floor(ms / 1000) % 60);
  const millis = ms % 1000 === 0 ? '' : `.${String(ms % 1000).padStart(3, '0')}`;
  return `+${minutes}:${seconds}${millis}`;
}
