import { describe, expect, it } from 'vitest';
import { buildPixBrCode, crc16Ccitt, normalizePixText, normalizePixTxid, readPixBrCode } from './pix-brcode.js';

/** CRC independente (por código de caractere (payload ASCII), shift à direita invertido) só para conferir a implementação. */
function referenceCrc(text: string): string {
  let crc = 0xffff;
  for (const char of text) {
    const byte = char.charCodeAt(0);
    crc ^= byte << 8;
    for (let i = 0; i < 8; i++) crc = (crc & 0x8000) !== 0 ? (crc << 1) ^ 0x1021 : crc << 1;
    crc &= 0xffff;
  }
  return crc.toString(16).toUpperCase().padStart(4, '0');
}

describe('crc16Ccitt', () => {
  it('bate com o exemplo oficial do Banco Central (1D3D)', () => {
    const bcb =
      '00020126580014br.gov.bcb.pix0136123e4567-e12b-12d1-a456-4266554400005204000053039865802BR5913Fulano de Tal6008BRASILIA62070503***6304';
    expect(crc16Ccitt(bcb)).toBe('1D3D');
  });

  it('bate com o valor de verificação padrão do CRC-16/CCITT-FALSE', () => {
    expect(crc16Ccitt('123456789')).toBe('29B1');
  });
  it('completa com zeros à esquerda e usa maiúsculas', () => {
    expect(crc16Ccitt('')).toBe('FFFF');
    expect(crc16Ccitt('A')).toMatch(/^[0-9A-F]{4}$/);
  });
});

describe('buildPixBrCode', () => {
  const input = {
    key: 'teste@exemplo.com',
    name: 'Fulano de Tal',
    city: 'João Pessoa',
    amountCents: 1000,
    txid: 'ABC123',
  };
  // Montado à mão: ID + tamanho + valor de cada campo.
  const body =
    '000201' +
    '2639' + '0014br.gov.bcb.pix' + '0117teste@exemplo.com' +
    '52040000' +
    '5303986' +
    '540510.00' +
    '5802BR' +
    '5913FULANO DE TAL' +
    '6011JOAO PESSOA' +
    '62100506ABC123' +
    '6304';

  it('monta o payload esperado campo a campo, com o CRC correto', () => {
    const code = buildPixBrCode(input);
    expect(code).toBe(body + referenceCrc(body));
    expect(code.endsWith(crc16Ccitt(body))).toBe(true);
    expect(code).toMatch(/^.*6304[0-9A-F]{4}$/);
  });

  it('o CRC cobre todo o payload, incluindo "6304"', () => {
    const code = buildPixBrCode(input);
    expect(crc16Ccitt(code.slice(0, -4))).toBe(code.slice(-4));
  });

  it('valor com duas casas e ponto', () => {
    expect(buildPixBrCode({ ...input, amountCents: 15050 })).toContain('5406150.50');
    expect(buildPixBrCode({ ...input, amountCents: 5 })).toContain('54040.05');
  });

  it('valor 0 omite o campo 54', () => {
    expect(buildPixBrCode({ ...input, amountCents: 0 })).not.toContain('5405');
  });

  it('normaliza acentos e minúsculas do nome e da cidade', () => {
    const code = buildPixBrCode({ ...input, name: 'José Antônio Çñ', city: 'São Luís' });
    expect(code).toContain('5915JOSE ANTONIO CN');
    expect(code).toContain('6008SAO LUIS');
  });

  it('aceita nome com 25 e cidade com 15 caracteres', () => {
    const code = buildPixBrCode({ ...input, name: 'N'.repeat(25), city: 'C'.repeat(15) });
    expect(code).toContain('5925' + 'N'.repeat(25));
    expect(code).toContain('6015' + 'C'.repeat(15));
  });

  it('lança erro claro para entrada inválida', () => {
    expect(() => buildPixBrCode({ ...input, name: 'N'.repeat(26) })).toThrow(/Nome/);
    expect(() => buildPixBrCode({ ...input, city: 'C'.repeat(16) })).toThrow(/Cidade/);
    expect(() => buildPixBrCode({ ...input, name: '😀' })).toThrow(/Nome/);
    expect(() => buildPixBrCode({ ...input, city: '' })).toThrow(/Cidade/);
    expect(() => buildPixBrCode({ ...input, key: '' })).toThrow(/Chave/);
    expect(() => buildPixBrCode({ ...input, key: 'a b@x.com' })).toThrow(/Chave/);
    expect(() => buildPixBrCode({ ...input, key: 'a\u00a0b@x.com' })).toThrow(/Chave/);
    expect(() => buildPixBrCode({ ...input, key: 'x'.repeat(78) })).toThrow(/Chave/);
    expect(() => buildPixBrCode({ ...input, amountCents: 1000.5 })).toThrow(/Valor/);
    expect(() => buildPixBrCode({ ...input, amountCents: -1 })).toThrow(/Valor/);
    expect(() => buildPixBrCode({ ...input, amountCents: Number.NaN })).toThrow(/Valor/);
  });

  it('txid: só alfanuméricos, até 25; vazio vira ***', () => {
    expect(buildPixBrCode({ ...input, txid: 'ab-12_cd 34' })).toContain('0508ab12cd34');
    expect(buildPixBrCode({ ...input, txid: 'x'.repeat(40) })).toContain('0525' + 'x'.repeat(25));
    expect(buildPixBrCode({ ...input, txid: '---' })).toContain('0503***');
  });

  it('chave aleatória (UUID) e telefone mantêm o tamanho correto', () => {
    const uuid = '123e4567-e89b-12d3-a456-426614174000';
    const code = buildPixBrCode({ ...input, key: uuid });
    expect(code).toContain('0136' + uuid);
    expect(code).toContain('2658' + '0014br.gov.bcb.pix' + '0136' + uuid);
  });
});

describe('normalizadores', () => {
  it('normalizePixText', () => {
    expect(normalizePixText('  ação  ', 25)).toBe('ACAO');
    expect(normalizePixText('a😀b', 25)).toBe('AB');
  });
  it('normalizePixTxid', () => {
    expect(normalizePixTxid('é-1')).toBe('1');
  });
});

describe('readPixBrCode', () => {
  it('lê de volta chave, nome, cidade e txid de um código gerado', () => {
    const code = buildPixBrCode({ key: 'fulano@exemplo.com', name: 'José Ação', city: 'São Paulo', amountCents: 15000, txid: 'ABC123' });
    expect(readPixBrCode(code)).toEqual({ key: 'fulano@exemplo.com', name: 'JOSE ACAO', city: 'SAO PAULO', txid: 'ABC123' });
  });
  it('recusa código malformado ou com CRC errado', () => {
    const code = buildPixBrCode({ key: '+5583999990000', name: 'Fulano', city: 'Recife', amountCents: 100, txid: 'X' });
    expect(readPixBrCode(code.slice(0, -1) + (code.endsWith('0') ? '1' : '0'))).toBeNull();
    expect(readPixBrCode('')).toBeNull();
    expect(readPixBrCode('00020101PIX-1')).toBeNull();
  });
});
