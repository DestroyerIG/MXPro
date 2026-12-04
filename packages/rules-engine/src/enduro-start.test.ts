import { describe, expect, it } from 'vitest';
import { enduroStartTimes, orderByRaceNumber } from './enduro-start.js';

const e = (registrationId: string, raceNumber: string) => ({ registrationId, raceNumber });

describe('enduroStartTimes', () => {
  const t0 = Date.UTC(2027, 2, 13, 11, 0, 0);
  it('1 piloto por horário: um intervalo entre cada', () => {
    expect(enduroStartTimes(t0, 60, 1, 3)).toEqual([t0, t0 + 60_000, t0 + 120_000]);
  });
  it('N pilotos por horário: o grupo larga junto', () => {
    expect(enduroStartTimes(t0, 30, 3, 7)).toEqual([t0, t0, t0, t0 + 30_000, t0 + 30_000, t0 + 30_000, t0 + 60_000]);
  });
  it('intervalo de uma hora e lista vazia', () => {
    expect(enduroStartTimes(t0, 3600, 1, 2)).toEqual([t0, t0 + 3_600_000]);
    expect(enduroStartTimes(t0, 60, 1, 0)).toEqual([]);
  });
  it('recusa parâmetros inválidos', () => {
    expect(() => enduroStartTimes(t0, 0, 1, 1)).toThrow();
    expect(() => enduroStartTimes(t0, 60, 0, 1)).toThrow();
  });
});

describe('orderByRaceNumber', () => {
  it('numérico: 2 antes de 10', () => {
    expect(orderByRaceNumber([e('a', '10'), e('b', '2'), e('c', '100')])).toEqual(['b', 'a', 'c']);
  });
  it('alfanumérico: comparação de texto numérica', () => {
    expect(orderByRaceNumber([e('a', '12A'), e('b', '2'), e('c', '2B'), e('d', '3')])).toEqual(['b', 'c', 'd', 'a']);
  });
  it('empate de nº: desempata pelo id', () => {
    expect(orderByRaceNumber([e('z', '7'), e('a', '7')])).toEqual(['a', 'z']);
  });
});
