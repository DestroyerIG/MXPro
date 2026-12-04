/**
 * Leitura e formatação de tempo digitado (Enduro). Tudo em ms inteiros; nunca soma strings.
 * Aceita `ss.mmm`, `m:ss.mmm` e `h:mm:ss.mmm`; 0 a 3 casas decimais (completadas com zeros),
 * com ponto ou vírgula.
 */

export type ParsedTime = { ok: true; ms: number } | { ok: false; message: string };

export const MIN_STAGE_TIME_MS = 1_000;
export const MAX_STAGE_TIME_MS = 86_400_000;

const FORMAT_MESSAGE = 'Use o formato m:ss.mmm (ex.: 4:12.310).';

// [h:]m:ss | ss  (+ fração opcional de 1 a 3 dígitos)
const PATTERN = /^(?:(?:(\d{1,2}):)?(\d{1,2}):)?(\d{1,6})(?:[.,](\d{1,3}))?$/;

export function parseTimeInput(text: string): ParsedTime {
  const input = text.trim();
  const m = PATTERN.exec(input);
  if (!m) return { ok: false, message: FORMAT_MESSAGE };
  const [, h, min, sec, frac] = m;
  const hasHours = h !== undefined;
  const hasMinutes = min !== undefined;
  // Com minutos (ou horas) presentes, segundos têm exatamente 2 dígitos (evita ler "4:5" como 4:05 em silêncio) e ficam abaixo de 60; minutos com horas também.
  if (hasMinutes && (sec!.length !== 2 || Number(sec) >= 60)) return { ok: false, message: FORMAT_MESSAGE };
  if (hasHours && Number(min) >= 60) return { ok: false, message: FORMAT_MESSAGE };
  const ms = ((Number(h ?? 0) * 60 + Number(min ?? 0)) * 60 + Number(sec)) * 1000 + Number((frac ?? '').padEnd(3, '0'));
  if (ms < MIN_STAGE_TIME_MS) return { ok: false, message: 'O tempo deve ser de pelo menos 1 segundo.' };
  if (ms > MAX_STAGE_TIME_MS) return { ok: false, message: 'O tempo deve ser de no máximo 24 horas.' };
  return { ok: true, ms };
}

/** `m:ss.mmm`, ou `h:mm:ss.mmm` a partir de 1 h. */
export function formatTimeMs(ms: number): string {
  const totalSeconds = Math.floor(ms / 1000);
  const milli = String(ms % 1000).padStart(3, '0');
  const s = String(totalSeconds % 60).padStart(2, '0');
  const minutes = Math.floor(totalSeconds / 60);
  if (minutes < 60) return `${minutes}:${s}.${milli}`;
  return `${Math.floor(minutes / 60)}:${String(minutes % 60).padStart(2, '0')}:${s}.${milli}`;
}
