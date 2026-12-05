import { chPenaltyText, clockPartsToMinute, controlDeviationText, controlIdealText, minuteToClockParts, minuteToClockText, parseClockText } from './enduro-ch';

describe('enduro-ch (exibição e entrada dos CH)', () => {
  it('minuto do dia vira caixas e texto hh:mm', () => {
    expect(minuteToClockParts(587)).toEqual({ hh: '09', mm: '47' });
    expect(minuteToClockParts(0)).toEqual({ hh: '00', mm: '00' });
    expect(minuteToClockText(1439)).toBe('23:59');
  });

  it('caixas viram minuto do dia; vazias apagam; minuto vazio vale 00', () => {
    expect(clockPartsToMinute({ hh: '09', mm: '47' })).toEqual({ ok: true, minute: 587 });
    expect(clockPartsToMinute({ hh: '', mm: '' })).toEqual({ ok: true, minute: null });
    expect(clockPartsToMinute({ hh: '9', mm: '' })).toEqual({ ok: true, minute: 540 });
  });

  it('hora acima de 23, minuto acima de 59 ou hora vazia são erro', () => {
    expect(clockPartsToMinute({ hh: '24', mm: '00' })).toEqual({ ok: false, message: 'Hora inválida: use de 00 a 23.' });
    expect(clockPartsToMinute({ hh: '09', mm: '60' })).toEqual({ ok: false, message: 'Minuto inválido: use de 00 a 59.' });
    expect(clockPartsToMinute({ hh: '', mm: '30' })).toEqual({ ok: false, message: 'Informe a hora.' });
  });

  it('texto colado é lido como hh:mm', () => {
    expect(parseClockText('09:47')).toEqual({ ok: true, parts: { hh: '09', mm: '47' } });
    expect(parseClockText(' 9h5 ')).toEqual({ ok: true, parts: { hh: '09', mm: '05' } });
    expect(parseClockText('0947')).toEqual({ ok: true, parts: { hh: '09', mm: '47' } });
    expect(parseClockText('25:00')).toEqual({ ok: false, message: 'Hora inválida: use de 00 a 23.' });
    expect(parseClockText('9:47:10')).toEqual({ ok: false, message: 'Use o formato hh:mm (ex.: 09:47).' });
  });

  it('cabeçalho com o tempo ideal', () => {
    expect(controlIdealText(90)).toBe('ideal +1:30');
    expect(controlIdealText(45)).toBe('ideal +0:45');
  });

  it('desvio: atraso, adiantamento e no horário', () => {
    expect(controlDeviationText(2)).toBe('+2 min');
    expect(controlDeviationText(-1)).toBe('−1 min');
    expect(controlDeviationText(0)).toBe('no horário');
  });

  it('penalidade dos CH em +m:ss, vazia quando zero', () => {
    expect(chPenaltyText(0)).toBe('');
    expect(chPenaltyText(30_000)).toBe('+0:30');
    expect(chPenaltyText(90_000)).toBe('+1:30');
    expect(chPenaltyText(61_500)).toBe('+1:01.500');
  });
});
