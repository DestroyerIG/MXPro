/**
 * Lê a penalidade digitada pelo organizador e devolve ms inteiros, ou nulo se o formato não for aceito.
 * Aceita segundos ("10" ou "10s") e minutos "m:ss" ("1:05" = 65 s). Fração ("1,5") não: penalidade de
 * prova é em segundos inteiros, e "1,5" é ambíguo (1,5 s ou 1:05?).
 */
export function parsePenaltyMs(text: string): number | null {
  const value = text.trim();
  const seconds = /^(\d{1,4})\s*s?$/i.exec(value);
  if (seconds) return Number(seconds[1]) * 1000;
  const minutes = /^(\d{1,2}):([0-5]\d)$/.exec(value);
  if (minutes) return (Number(minutes[1]) * 60 + Number(minutes[2])) * 1000;
  return null;
}

export const PENALTY_FORMAT_MESSAGE = 'Use segundos (10) ou minutos (1:05).';
/** Teto da API (`penaltyBodySchema`): 1 hora. */
export const MAX_PENALTY_MS = 3_600_000;
