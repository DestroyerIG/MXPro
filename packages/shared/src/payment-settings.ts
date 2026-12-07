import { z } from 'zod';

/** Forma de recebimento das inscrições (Financeiro). */
export const PAYMENT_MODES = ['MERCADO_PAGO', 'MANUAL_PIX'] as const;
export type PaymentMode = (typeof PAYMENT_MODES)[number];

/** Reserva da vaga no modo Pix manual, enquanto a secretaria confere o comprovante. */
export const MANUAL_PIX_HOLD_HOURS = 48;

/** Resposta de GET/PUT /api/settings/payment. */
export interface PaymentSettingsDto {
  paymentMode: PaymentMode;
  manualPixKey: string | null;
  manualPixName: string | null;
  manualPixCity: string | null;
  /** Só dígitos com DDI (ex.: 5583999990000). */
  manualPixWhatsapp: string | null;
}

export const DEFAULT_PAYMENT_SETTINGS: PaymentSettingsDto = {
  paymentMode: 'MERCADO_PAGO',
  manualPixKey: null,
  manualPixName: null,
  manualPixCity: null,
  manualPixWhatsapp: null,
};

const emptyToNull = (v: unknown) => (typeof v === 'string' && v.trim() === '' ? null : v);

/** Corpo de PUT /api/settings/payment (somente organizador). */
export const paymentSettingsSchema = z
  .object({
    paymentMode: z.enum(PAYMENT_MODES, 'Escolha a forma de recebimento.'),
    manualPixKey: z.preprocess(
      emptyToNull,
      z.string().trim().max(77, 'Use no máximo 77 caracteres.').nullable().default(null),
    ),
    manualPixName: z.preprocess(
      emptyToNull,
      z.string().trim().max(25, 'Use no máximo 25 caracteres.').nullable().default(null),
    ),
    manualPixCity: z.preprocess(
      emptyToNull,
      z.string().trim().max(15, 'Use no máximo 15 caracteres.').nullable().default(null),
    ),
    manualPixWhatsapp: z.preprocess(
      emptyToNull,
      z
        .string()
        .trim()
        .regex(/^\d{12,13}$/, 'Use só dígitos, com DDI e DDD, ex.: 5583999990000.')
        .nullable()
        .default(null),
    ),
  })
  .superRefine((s, ctx) => {
    if (s.paymentMode !== 'MANUAL_PIX') return;
    const required = [
      ['manualPixKey', s.manualPixKey, 'Informe a chave Pix.'],
      ['manualPixName', s.manualPixName, 'Informe o nome do recebedor.'],
      ['manualPixCity', s.manualPixCity, 'Informe a cidade.'],
    ] as const;
    for (const [path, value, message] of required) {
      if (!value) ctx.addIssue({ code: 'custom', path: [path], message });
    }
  });
export type UpdatePaymentSettingsRequest = z.input<typeof paymentSettingsSchema>;
