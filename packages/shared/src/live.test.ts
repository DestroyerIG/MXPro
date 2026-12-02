import { describe, expect, it } from 'vitest';
import { eventDayKey, publicDisplayName } from './live.js';

describe('publicDisplayName', () => {
  it('mantém o nome completo e normaliza espaços', () => {
    expect(publicDisplayName('Rafael Menezes', 'FULL_NAME')).toBe('Rafael Menezes');
    expect(publicDisplayName('  Ana  Paula ', 'FULL_NAME')).toBe('Ana Paula');
  });

  it('reduz a iniciais ignorando partículas', () => {
    expect(publicDisplayName('Rafael Menezes', 'INITIALS')).toBe('R. M.');
    expect(publicDisplayName('Maria da Silva', 'INITIALS')).toBe('M. S.');
    expect(publicDisplayName('  Ítalo   dos  Anjos ', 'INITIALS')).toBe('Í. A.');
    expect(publicDisplayName('Pelé', 'INITIALS')).toBe('P.');
  });

  it('usa todas as palavras se todas forem partículas', () => {
    expect(publicDisplayName('de da', 'INITIALS')).toBe('D. D.');
  });
});

describe('eventDayKey', () => {
  it('devolve a data no fuso do evento', () => {
    expect(eventDayKey(Date.UTC(2027, 2, 14, 2, 50), 'America/Sao_Paulo')).toBe('2027-03-13');
    expect(eventDayKey(Date.UTC(2027, 2, 14, 3, 0), 'America/Sao_Paulo')).toBe('2027-03-14');
  });
});
