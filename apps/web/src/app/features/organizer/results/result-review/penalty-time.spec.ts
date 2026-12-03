import { parsePenaltyMs } from './penalty-time';

describe('parsePenaltyMs', () => {
  it('segundos com ou sem "s" e minutos m:ss viram ms', () => {
    expect(parsePenaltyMs('10')).toBe(10_000);
    expect(parsePenaltyMs('10s')).toBe(10_000);
    expect(parsePenaltyMs(' 10 s ')).toBe(10_000);
    expect(parsePenaltyMs('1:05')).toBe(65_000);
    expect(parsePenaltyMs('0:30')).toBe(30_000);
  });

  it('qualquer outro formato é nulo', () => {
    for (const text of ['', '1,5', '1.5', '1:5', '1:60', 'abc', '-10', '10m', '1:05.000']) expect(parsePenaltyMs(text)).toBeNull();
  });
});
