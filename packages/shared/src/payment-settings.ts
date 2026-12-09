import { z } from 'zod';
import { normalizePixText } from './pix-brcode.js';
import { MAX_SERVICE_FEE_FIXED_CENTS, MAX_SERVICE_FEE_PERCENT_BP } from './service-fee.js';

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
  /** Taxa do Mercado Pago repassada ao piloto: percentual em centésimos de ponto (99 = 0,99%). */
  serviceFeePercentBp: number;
  /** Parte fixa da taxa, em centavos. */
  serviceFeeFixedCents: number;
}

export const DEFAULT_PAYMENT_SETTINGS: PaymentSettingsDto = {
  paymentMode: 'MERCADO_PAGO',
  manualPixKey: null,
  manualPixName: null,
  manualPixCity: null,
  manualPixWhatsapp: null,
  serviceFeePercentBp: 0,
  serviceFeeFixedCents: 0,
};

const INVALID_KEY = 'Chave Pix inválida. Use e-mail, celular com +55, CPF/CNPJ só com números ou chave aleatória.';
const EMAIL = /^[\x21-\x7e]+@[\x21-\x7e]+\.[\x21-\x7e]+$/;
const PHONE = /^\+55\d{10,11}$/;
const CPF_CNPJ = /^(\d{11}|\d{14})$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * "" vira null; e-mail e chave aleatória (UUID) em minúsculas; CPF/CNPJ sem pontos, traço e barra.
 * O UUID é conferido ANTES de tirar a pontuação: um UUID só com dígitos e hífens viraria 32 dígitos.
 */
function normalizeKey(v: unknown): unknown {
  if (typeof v !== 'string') return v;
  const t = v.trim();
  if (t === '') return null;
  if (UUID.test(t)) return t.toLowerCase();
  if (t.includes('@')) return t.toLowerCase();
  if (/^[\d.\-/]+$/.test(t)) return t.replace(/[.\-/]/g, '');
  return t;
}

/**
 * Tamanho DEPOIS da normalização do BR Code (ex.: "ß" vira "SS"): é este que precisa caber no
 * limite; senão a configuração seria salva e o BR Code falharia depois.
 */
function fitsPix(text: string, max: number): boolean {
  const length = normalizePixText(text, Infinity).length;
  return length >= 1 && length <= max;
}

const emptyToNull = (v: unknown) => (typeof v === 'string' && v.trim() === '' ? null : v);

/**
 * Campos opcionais: omitido = não altera o valor salvo; null ou "" = limpa.
 * (Sem `.default(null)`: é isso que diferencia "omitido" de "limpar".)
 */
const patchFields = {
  paymentMode: z.enum(PAYMENT_MODES, 'Escolha a forma de recebimento.'),
  manualPixKey: z.preprocess(
    normalizeKey,
    z
      .string()
      .max(77, 'Use no máximo 77 caracteres.')
      .refine((k) => EMAIL.test(k) || PHONE.test(k) || CPF_CNPJ.test(k) || UUID.test(k), INVALID_KEY)
      .nullable()
      .optional(),
  ),
  manualPixName: z.preprocess(
    emptyToNull,
    z
      .string()
      .trim()
      .max(25, 'Use no máximo 25 caracteres.')
      .refine((n) => fitsPix(n, 25), 'Nome do recebedor precisa ter de 1 a 25 letras ou números válidos para o Pix.')
      .nullable()
      .optional(),
  ),
  manualPixCity: z.preprocess(
    emptyToNull,
    z
      .string()
      .trim()
      .max(15, 'Use no máximo 15 caracteres.')
      .refine((c) => fitsPix(c, 15), 'Cidade precisa ter de 1 a 15 letras ou números válidos para o Pix.')
      .nullable()
      .optional(),
  ),
  manualPixWhatsapp: z.preprocess(
    emptyToNull,
    z
      .string()
      .trim()
      .regex(/^\d{12,13}$/, 'Use só dígitos, com DDI e DDD, ex.: 5583999990000.')
      .nullable()
      .optional(),
  ),
  serviceFeePercentBp: z
    .int('Informe o percentual da taxa.')
    .min(0, 'O percentual não pode ser negativo.')
    .max(MAX_SERVICE_FEE_PERCENT_BP, 'Use no máximo 20%.')
    .optional(),
  serviceFeeFixedCents: z
    .int('Informe o valor fixo da taxa.')
    .min(0, 'O valor fixo não pode ser negativo.')
    .max(MAX_SERVICE_FEE_FIXED_CENTS, 'Use no máximo R$ 100,00.')
    .optional(),
};

/** Corpo de PUT /api/settings/payment: parcial (campo omitido mantém o valor salvo). */
export const paymentSettingsPatchSchema = z.object(patchFields);
export type UpdatePaymentSettingsRequest = z.input<typeof paymentSettingsPatchSchema>;

/**
 * Configuração completa (já mesclada com o que está salvo): MANUAL_PIX exige chave, nome e cidade.
 * Campos ausentes viram null.
 */
export const paymentSettingsSchema = z
  .object({
    ...patchFields,
    manualPixKey: patchFields.manualPixKey.transform((v) => v ?? null),
    manualPixName: patchFields.manualPixName.transform((v) => v ?? null),
    manualPixCity: patchFields.manualPixCity.transform((v) => v ?? null),
    manualPixWhatsapp: patchFields.manualPixWhatsapp.transform((v) => v ?? null),
    serviceFeePercentBp: patchFields.serviceFeePercentBp.transform((v) => v ?? 0),
    serviceFeeFixedCents: patchFields.serviceFeeFixedCents.transform((v) => v ?? 0),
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
