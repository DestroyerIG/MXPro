/**
 * Grid de largada do Enduro (por categoria e dia): ordem por nº de largada e horário de cada posição.
 * Funções puras e determinísticas, sem I/O. A ordem por sorteio/inscrição reaproveita `buildGrid`.
 */

export interface RaceNumberEntry {
  registrationId: string;
  raceNumber: string;
}

const onlyDigits = (s: string) => /^\d+$/.test(s);

/**
 * Ids na ordem crescente de nº de largada: numérico quando os dois forem só dígitos; senão comparação
 * de texto ("12A" depois de "2"). Empate (mesmo nº) desempata pelo id, para a ordem não depender de quem veio primeiro.
 */
export function orderByRaceNumber(entries: readonly RaceNumberEntry[]): string[] {
  const text = new Intl.Collator('pt-BR', { numeric: true });
  return [...entries]
    .sort((a, b) => {
      const byNumber =
        onlyDigits(a.raceNumber) && onlyDigits(b.raceNumber) ? Number(a.raceNumber) - Number(b.raceNumber) : text.compare(a.raceNumber, b.raceNumber);
      if (byNumber !== 0) return byNumber;
      return a.registrationId < b.registrationId ? -1 : a.registrationId > b.registrationId ? 1 : 0;
    })
    .map((e) => e.registrationId);
}

/**
 * Instante de largada (ms desde 1970) de cada posição, de 1 a `count`: o piloto na posição `p` larga em
 * `firstStartMs + floor((p - 1) / ridersPerSlot) * intervalSeconds * 1000`.
 */
export function enduroStartTimes(firstStartMs: number, intervalSeconds: number, ridersPerSlot: number, count: number): number[] {
  if (!Number.isInteger(intervalSeconds) || intervalSeconds <= 0) throw new Error(`Intervalo inválido: ${intervalSeconds}`);
  if (!Number.isInteger(ridersPerSlot) || ridersPerSlot <= 0) throw new Error(`Pilotos por horário inválido: ${ridersPerSlot}`);
  return Array.from({ length: Math.max(0, count) }, (_, i) => firstStartMs + Math.floor(i / ridersPerSlot) * intervalSeconds * 1000);
}
