import { z } from 'zod';
import { newPasswordSchema } from './auth.js';
import { INSPECTION_STATUSES, RACE_NUMBER_PATTERN, WHATSAPP_MESSAGE, normalizeWhatsapp } from './registrations-defaults.js';

export * from './registrations-defaults.js';

/**
 * Validação da inscrição (formulário público). O piloto informa só o que o escopo pede: nome,
 * nº de largada, categoria, moto, equipe, WhatsApp (para a organização avisar de diferença de valor)
 * e o aceite do termo (LGPD: coletar o mínimo).
 */

/** WhatsApp como o piloto digitou; sai normalizado (`5583999990000`). */
export const whatsappSchema = z
  .string(WHATSAPP_MESSAGE)
  .transform((v, ctx) => {
    const digits = normalizeWhatsapp(v);
    if (digits === null) {
      ctx.addIssue({ code: 'custom', message: WHATSAPP_MESSAGE });
      return z.NEVER;
    }
    return digits;
  });

/** Conta criada na primeira inscrição (quem já tem conta entra antes e não manda este bloco). */
export const pilotAccountSchema = z.object({
  name: z
    .string('Informe o nome completo.')
    .trim()
    .max(120, 'Use no máximo 120 caracteres.')
    .refine((v) => v.split(/\s+/).filter(Boolean).length >= 2, 'Informe o nome completo (nome e sobrenome).'),
  email: z
    .string('Informe o e-mail.')
    .trim()
    .toLowerCase()
    .pipe(z.email('Informe um e-mail válido.').max(254, 'E-mail longo demais.')),
  password: newPasswordSchema,
  acceptPrivacy: z.literal(true, 'Aceite a política de privacidade para criar a conta.'),
});
export type PilotAccountInput = z.input<typeof pilotAccountSchema>;

export const createRegistrationSchema = z.object({
  eventCategoryId: z.uuid('Escolha a categoria.'),
  raceNumber: z
    .string('Informe o número de largada.')
    .trim()
    .regex(RACE_NUMBER_PATTERN, 'Use de 1 a 3 dígitos (ex.: 27 ou 05).'),
  bike: z
    .string('Informe a moto.')
    .trim()
    .min(2, 'Informe a moto (ex.: Honda CRF 250F).')
    .max(60, 'Use no máximo 60 caracteres.'),
  team: z
    .string()
    .trim()
    .max(60, 'Use no máximo 60 caracteres.')
    .optional()
    .transform((v) => (v ? v : null)),
  whatsapp: whatsappSchema,
  acceptWaiver: z.literal(true, 'Aceite o termo de responsabilidade para continuar.'),
  account: pilotAccountSchema.optional(),
});
export type CreateRegistrationRequest = z.input<typeof createRegistrationSchema>;

/** Vistoria (check-in): aprovar, reprovar ou voltar para pendente. */
export const updateInspectionSchema = z.object({
  status: z.enum(INSPECTION_STATUSES, 'Escolha a situação da vistoria.'),
});
export type UpdateInspectionRequest = z.input<typeof updateInspectionSchema>;

/** Troca do nº de largada pela equipe: motivo obrigatório (fica na auditoria). */
export const changeRaceNumberSchema = z.object({
  raceNumber: z
    .string('Informe o número de largada.')
    .trim()
    .regex(RACE_NUMBER_PATTERN, 'Use de 1 a 3 dígitos (ex.: 27 ou 05).'),
  reason: z
    .string('Informe o motivo da troca.')
    .trim()
    .min(5, 'Informe o motivo da troca (ao menos 5 caracteres).')
    .max(300, 'Use no máximo 300 caracteres.'),
});
export type ChangeRaceNumberRequest = z.input<typeof changeRaceNumberSchema>;

/** Baixa manual do pagamento pela equipe: motivo obrigatório (fica na auditoria). */
export const confirmPaymentSchema = z.object({
  reason: z
    .string('Informe o motivo da baixa.')
    .trim()
    .min(3, 'Informe o motivo da baixa (ao menos 3 caracteres).')
    .max(200, 'Use no máximo 200 caracteres.'),
});
export type ConfirmPaymentRequest = z.input<typeof confirmPaymentSchema>;

const moneyReason = (what: string) =>
  z
    .string(`Informe o motivo${what}.`)
    .trim()
    .min(3, `Informe o motivo${what} (ao menos 3 caracteres).`)
    .max(200, 'Use no máximo 200 caracteres.');

/** Troca de categoria pelo organizador (o piloto se inscreveu na categoria errada). Motivo vai para a auditoria. */
export const changeCategorySchema = z.object({
  eventCategoryId: z.uuid('Escolha a nova categoria.'),
  reason: moneyReason(' da troca'),
});
export type ChangeCategoryRequest = z.input<typeof changeCategorySchema>;

/** Diferença recebida por fora (dinheiro, comprovante do Pix manual) ou devolvida ao piloto: motivo auditado. */
export const differenceReasonSchema = z.object({ reason: moneyReason('') });
export type DifferenceReasonRequest = z.input<typeof differenceReasonSchema>;

/**
 * Inscrição manual (secretaria): piloto já cadastrado ou novo (e-mail opcional, sem senha) e o termo
 * assinado em papel. Nº, moto e equipe seguem as regras da inscrição pública.
 */
/**
 * Bloco do piloto da inscrição manual: ou `existingPilotId` (piloto já cadastrado) ou `name` (novo, com
 * e-mail opcional). Validado campo a campo (e não por `z.union`) para o erro apontar o campo certo.
 * E-mail vazio ("") vale como ausente: o formulário manda o campo em branco.
 */
const manualPilotSchema = z
  .object({
    existingPilotId: z.string().optional(),
    name: z.string().trim().max(120, 'Use no máximo 120 caracteres.').optional(),
    email: z
      .string('Informe um e-mail válido.')
      .trim()
      .toLowerCase()
      .optional()
      .transform((v) => (v ? v : undefined)),
  })
  .superRefine((p, ctx) => {
    if (p.existingPilotId) {
      if (!z.uuid().safeParse(p.existingPilotId).success) ctx.addIssue({ code: 'custom', path: ['existingPilotId'], message: 'Piloto inválido.' });
      return;
    }
    if (!p.name || p.name.length < 2) ctx.addIssue({ code: 'custom', path: ['name'], message: 'Informe o nome do piloto.' });
    if (p.email && !z.email().max(254).safeParse(p.email).success) {
      ctx.addIssue({ code: 'custom', path: ['email'], message: 'Informe um e-mail válido.' });
    }
  })
  .transform((p) =>
    p.existingPilotId
      ? ({ existingPilotId: p.existingPilotId } as { existingPilotId: string })
      : ({ name: p.name!, ...(p.email ? { email: p.email } : {}) } as { name: string; email?: string }),
  );

export const createManualRegistrationSchema = z.object({
  pilot: manualPilotSchema,
  eventCategoryId: createRegistrationSchema.shape.eventCategoryId,
  raceNumber: createRegistrationSchema.shape.raceNumber,
  bike: createRegistrationSchema.shape.bike,
  team: createRegistrationSchema.shape.team,
  /** Opcional na inscrição manual (a secretaria nem sempre tem o número); vazio = sem número. */
  whatsapp: z
    .string(WHATSAPP_MESSAGE)
    .optional()
    .transform((v) => (v && v.trim() ? v : undefined))
    .pipe(whatsappSchema.optional())
    .transform((v) => v ?? null),
  paperConsent: z.literal(true, 'Confirme que o termo e a política de privacidade foram assinados em papel.'),
});
export type CreateManualRegistrationRequest = z.input<typeof createManualRegistrationSchema>;

/** Item da busca de pilotos (só equipe): e-mail mascarado, nunca completo. */
export interface PilotSearchItemDto {
  id: string;
  name: string;
  /** Formato `r***@gmail.com`; nulo se o piloto não tem e-mail. */
  emailMasked: string | null;
  lastRaceNumber: string | null;
}
