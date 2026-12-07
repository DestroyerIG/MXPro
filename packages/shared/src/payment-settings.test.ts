import { describe, expect, it } from 'vitest';
import { paymentSettingsSchema } from './payment-settings.js';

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
});
