import { describe, expect, it } from 'vitest';
import { paymentSettingsPatchSchema, paymentSettingsSchema } from './payment-settings.js';
import { buildPixBrCode } from './pix-brcode.js';

const FULL = { paymentMode: 'MANUAL_PIX', manualPixKey: 'a@b.com', manualPixName: 'Fulano', manualPixCity: 'Recife' };

describe('paymentSettingsSchema', () => {
  it('MERCADO_PAGO não exige dados do Pix', () => {
    expect(paymentSettingsSchema.parse({ paymentMode: 'MERCADO_PAGO' })).toMatchObject({ manualPixKey: null });
  });
  it('MANUAL_PIX exige chave, nome e cidade', () => {
    const r = paymentSettingsSchema.safeParse({ paymentMode: 'MANUAL_PIX' });
    expect(r.success ? [] : r.error.issues.map((i) => i.path[0])).toEqual(['manualPixKey', 'manualPixName', 'manualPixCity']);
  });
  it('respeita os limites de tamanho', () => {
    expect(paymentSettingsSchema.safeParse({ ...FULL, manualPixKey: 'x'.repeat(78) }).success).toBe(false);
    expect(paymentSettingsSchema.safeParse({ ...FULL, manualPixName: 'x'.repeat(26) }).success).toBe(false);
    expect(paymentSettingsSchema.safeParse({ ...FULL, manualPixCity: 'x'.repeat(16) }).success).toBe(false);
  });
  it('WhatsApp: só dígitos, 12 a 13; vazio vira null', () => {
    expect(paymentSettingsSchema.safeParse({ ...FULL, manualPixWhatsapp: '5583999990000' }).success).toBe(true);
    expect(paymentSettingsSchema.safeParse({ ...FULL, manualPixWhatsapp: '(83) 99999-0000' }).success).toBe(false);
    expect(paymentSettingsSchema.safeParse({ ...FULL, manualPixWhatsapp: '55839999' }).success).toBe(false);
    expect(paymentSettingsSchema.parse({ ...FULL, manualPixWhatsapp: '' }).manualPixWhatsapp).toBeNull();
  });

  describe('chave Pix', () => {
    const key = (manualPixKey: string) => paymentSettingsSchema.safeParse({ ...FULL, manualPixKey });
    const parsed = (manualPixKey: string) => paymentSettingsSchema.parse({ ...FULL, manualPixKey }).manualPixKey;

    it('aceita e-mail (minúsculo), celular +55, CPF, CNPJ e UUID', () => {
      expect(parsed('  Fulano@Exemplo.COM ')).toBe('fulano@exemplo.com');
      expect(parsed('+5583999990000')).toBe('+5583999990000');
      expect(parsed('+558333334444')).toBe('+558333334444');
      expect(parsed('12345678901')).toBe('12345678901');
      expect(parsed('12345678000190')).toBe('12345678000190');
      expect(parsed('123e4567-e12b-12d1-a456-426655440000')).toBe('123e4567-e12b-12d1-a456-426655440000');
    });
    it('chave aleatória só com dígitos e hífens continua UUID (não vira CPF/CNPJ) e fica em minúsculas', () => {
      expect(parsed('12345678-1234-1234-1234-123456789012')).toBe('12345678-1234-1234-1234-123456789012');
      expect(parsed(' 123E4567-E12B-12D1-A456-426655440000 ')).toBe('123e4567-e12b-12d1-a456-426655440000');
    });
    it('tira pontos, traço e barra de CPF/CNPJ', () => {
      expect(parsed('123.456.789-01')).toBe('12345678901');
      expect(parsed('12.345.678/0001-90')).toBe('12345678000190');
    });
    it('recusa formatos inválidos com a mensagem em pt-BR', () => {
      for (const k of ['(83) 99999-0000', '+55839999', '123456', 'a b@x.com', 'a\u00a0b@x.com', 'semarroba', 'não-é-chave']) {
        const r = key(k);
        expect(r.success, k).toBe(false);
        if (!r.success) expect(r.error.issues[0]!.message).toContain('Chave Pix inválida.');
      }
    });
  });

  it('recusa nome e cidade que ficam vazios depois da normalização', () => {
    const name = paymentSettingsSchema.safeParse({ ...FULL, manualPixName: '😀' });
    expect(name.success ? '' : name.error.issues[0]!.path[0]).toBe('manualPixName');
    const city = paymentSettingsSchema.safeParse({ ...FULL, manualPixCity: '™™' });
    expect(city.success ? '' : city.error.issues[0]!.path[0]).toBe('manualPixCity');
  });

  it('mede nome e cidade DEPOIS da normalização ("ß" vira "SS"): o que passa aqui gera BR Code', () => {
    // 13 caracteres digitados, 26 depois da normalização.
    const name = paymentSettingsSchema.safeParse({ ...FULL, manualPixName: 'ß'.repeat(13) });
    expect(name.success ? '' : name.error.issues[0]!.path[0]).toBe('manualPixName');
    const city = paymentSettingsSchema.safeParse({ ...FULL, manualPixCity: 'ß'.repeat(8) });
    expect(city.success ? '' : city.error.issues[0]!.path[0]).toBe('manualPixCity');

    const ok = paymentSettingsSchema.parse({ ...FULL, manualPixName: 'ß'.repeat(12) + 'a', manualPixCity: 'ß'.repeat(7) + 'a' });
    expect(() =>
      buildPixBrCode({ key: ok.manualPixKey!, name: ok.manualPixName!, city: ok.manualPixCity!, amountCents: 100, txid: 'A' }),
    ).not.toThrow();
  });

  it('patch: campo omitido fica undefined, null e "" limpam', () => {
    const p = paymentSettingsPatchSchema.parse({ paymentMode: 'MERCADO_PAGO', manualPixKey: '', manualPixName: null });
    expect(p.manualPixKey).toBeNull();
    expect(p.manualPixName).toBeNull();
    expect('manualPixCity' in p && p.manualPixCity !== undefined).toBe(false);
  });
});
