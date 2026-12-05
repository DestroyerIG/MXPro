/**
 * Conversões entre horário local do evento (`America/Sao_Paulo` etc.) e instante UTC, sem biblioteca:
 * usa o `Intl` do Node, que conhece as regras de fuso (inclusive horário de verão).
 */

/** Deslocamento (ms) do fuso em relação ao UTC no instante `at` (negativo a oeste de Greenwich). */
function offsetMs(at: number, timeZone: string): number {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat('en-US', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' })
      .formatToParts(at)
      .map((x) => [x.type, x.value]),
  );
  const asUtc = Date.UTC(Number(p['year']), Number(p['month']) - 1, Number(p['day']), Number(p['hour']), Number(p['minute']), Number(p['second']));
  return asUtc - Math.floor(at / 1000) * 1000;
}

/** Instante UTC (ms) em que o relógio do `timeZone` marca `day` (`AAAA-MM-DD`) às `time` (`HH:mm`). */
export function zonedToUtcMs(day: string, time: string, timeZone: string): number {
  const [y, mo, d] = day.split('-').map(Number) as [number, number, number];
  const [h, mi] = time.split(':').map(Number) as [number, number];
  const naive = Date.UTC(y, mo - 1, d, h, mi);
  // Duas passadas cobrem a virada do horário de verão (o deslocamento muda entre a estimativa e o resultado).
  const first = naive - offsetMs(naive, timeZone);
  return naive - offsetMs(first, timeZone);
}

/** `HH:mm` do relógio do `timeZone` no instante `at` (ms). */
export function utcMsToZonedHHmm(at: number, timeZone: string): string {
  return new Intl.DateTimeFormat('pt-BR', { timeZone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(at);
}

/**
 * Minuto do dia (0–1439) do relógio do `timeZone` no instante `at` (ms). Os segundos são **truncados**:
 * o grid do Enduro usa intervalos múltiplos de 30 s, e a largada 08:00:30 conta como minuto 08:00 para os CH.
 */
export function utcMsToZonedMinuteOfDay(at: number, timeZone: string): number {
  const [h, m] = utcMsToZonedHHmm(at, timeZone).split(':').map(Number) as [number, number];
  return h * 60 + m;
}
