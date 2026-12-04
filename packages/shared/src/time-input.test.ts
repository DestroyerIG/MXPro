import { describe, expect, it } from 'vitest';
import { formatTimeMs, parseTimeInput } from './time-input.js';

describe('parseTimeInput', () => {
  it.each([
    ['4:12.310', 252_310],
    ['4:12,3', 252_300],
    ['252.31', 252_310],
    ['1:02:03.004', 3_723_004],
    ['4:12', 252_000],
    [' 4:12.310 ', 252_310],
  ])('aceita %s', (text, ms) => {
    expect(parseTimeInput(text)).toEqual({ ok: true, ms });
  });

  it.each(['', '4:61.000', 'abc', '4:12.3456', '1:61:00', '4:5.000'])('recusa "%s" com a mensagem de formato', (text) => {
    expect(parseTimeInput(text)).toEqual({ ok: false, message: 'Use o formato m:ss.mmm (ex.: 4:12.310).' });
  });

  it('recusa abaixo de 1 segundo', () => {
    expect(parseTimeInput('0.5')).toEqual({ ok: false, message: 'O tempo deve ser de pelo menos 1 segundo.' });
  });

  it('recusa acima de 24 horas e aceita o limite de 1 s', () => {
    expect(parseTimeInput('25:00:00')).toEqual({ ok: false, message: 'O tempo deve ser de no máximo 24 horas.' });
    expect(parseTimeInput('1.000')).toEqual({ ok: true, ms: 1_000 });
  });
});

describe('formatTimeMs', () => {
  it('formata m:ss.mmm e h:mm:ss.mmm', () => {
    expect(formatTimeMs(252_310)).toBe('4:12.310');
    expect(formatTimeMs(3_723_004)).toBe('1:02:03.004');
    expect(formatTimeMs(1_000)).toBe('0:01.000');
  });
});
