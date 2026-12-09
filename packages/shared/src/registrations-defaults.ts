import type { Modality } from './events-defaults.js';
import type { PaymentMode } from './payment-settings.js';

/**
 * Inscrições (ADR 0004): tipos e constantes SEM Zod (o front importa daqui; a validação da entrada
 * fica em registrations.ts).
 */

export const REGISTRATION_STATUSES = ['PENDING_PAYMENT', 'CONFIRMED', 'EXPIRED', 'CANCELED'] as const;
export type RegistrationStatus = (typeof REGISTRATION_STATUSES)[number];
export const REGISTRATION_STATUS_LABELS: Record<RegistrationStatus, string> = {
  PENDING_PAYMENT: 'Aguardando pagamento',
  CONFIRMED: 'Confirmada',
  EXPIRED: 'Prazo de pagamento vencido',
  CANCELED: 'Cancelada',
};

/** Versão dos textos aceitos (política de privacidade e termo de responsabilidade). */
export const CONSENT_DOCUMENT_VERSION = '2026-11';

/** Nº de largada: 1 a 3 dígitos, como TEXTO ("05" e "5" são placas diferentes). */
export const RACE_NUMBER_PATTERN = /^[0-9]{1,3}$/;

/** Página pública do evento (sem login): só o necessário para se inscrever. Nenhum dado pessoal. */
export interface PublicEventDto {
  id: string;
  name: string;
  startDate: string;
  endDate: string;
  timeZone: string;
  venue: string;
  city: string;
  state: string;
  registration: { isOpen: boolean; opensAt: string | null; closesAt: string | null };
  /** Versão da logo (16 primeiros hex do sha256) para montar `…/logo?v=`; null = sem logo. */
  logoVersion: string | null;
  categories: PublicEventCategoryDto[];
}

export interface PublicEventCategoryDto {
  /** Id da categoria DO EVENTO (é ele que vai na inscrição). */
  id: string;
  name: string;
  description: string | null;
  modality: Modality;
  entryFeeCents: number;
  /** Taxa do Mercado Pago que o piloto paga além do valor (0 no Pix manual ou sem taxa configurada). */
  serviceFeeCents: number;
  /** Vagas restantes (null = sem limite). Reservas aguardando Pix contam como ocupadas. */
  spotsLeft: number | null;
}

/** Pix em aberto de uma inscrição. */
export interface PixChargeDto {
  paymentId: string;
  status: 'PENDING' | 'PAID' | 'EXPIRED' | 'REFUNDED' | 'CANCELED';
  /** Total do Pix (inscrição + taxa). */
  amountCents: number;
  /** Taxa do Mercado Pago repassada ao piloto, já dentro de `amountCents` (0 no Pix manual). */
  feeCents: number;
  /** Pix "copia e cola"; o QR Code é desenhado a partir dele. */
  pixCopyPaste: string;
  expiresAt: string;
  /** Como esta cobrança foi gerada (vale o modo da hora em que foi criada, não o atual). */
  mode: PaymentMode;
  /** Só no Pix manual: dados para o piloto conferir e enviar o comprovante. */
  manual: ManualPixDto | null;
}

/** Pix manual: o piloto paga na chave do organizador e envia o comprovante; a secretaria confirma. */
export interface ManualPixDto {
  /** Chave Pix gravada no BR Code desta cobrança. */
  key: string;
  /** Nome do recebedor como está no BR Code (maiúsculas, sem acento). */
  name: string;
  /** WhatsApp para o comprovante (só dígitos com DDI) ou null se não configurado. */
  whatsapp: string | null;
  /** Código da inscrição (também é o txid do BR Code): 25 primeiros hex do id, em maiúsculas. */
  code: string;
}

/** Inscrição vista pelo próprio piloto (e pela equipe). */
export interface RegistrationDto {
  id: string;
  event: { id: string; name: string; startDate: string; timeZone: string; logoVersion: string | null };
  category: { id: string; name: string };
  raceNumber: string;
  bike: string;
  team: string | null;
  status: RegistrationStatus;
  entryFeeCents: number;
  /** Até quando a vaga fica reservada aguardando o Pix. */
  holdExpiresAt: string | null;
  confirmedAt: string | null;
  /** Pix em aberto (null se não houver: confirmada, vencida ou gratuita). */
  pix: PixChargeDto | null;
  /**
   * Algum Pix desta inscrição foi pago. Com status EXPIRED, é o caso "pago sem vaga" (pagou depois
   * de a reserva vencer e a vaga ou o número já tinham sido ocupados): a organização resolve.
   */
  paymentReceived: boolean;
}

/** Resposta da inscrição: a inscrição e, se o Pix não pôde ser gerado agora, o motivo (dá para tentar de novo). */
export interface CreateRegistrationResponse {
  registration: RegistrationDto;
  pixError: string | null;
}

// ─── Lista de inscritos (secretaria/organizador) ───────────────────────────────────────────

export const INSPECTION_STATUSES = ['PENDING', 'APPROVED', 'REJECTED'] as const;
export type InspectionStatus = (typeof INSPECTION_STATUSES)[number];
export const INSPECTION_STATUS_LABELS: Record<InspectionStatus, string> = {
  PENDING: 'Pendente',
  APPROVED: 'Aprovada',
  REJECTED: 'Reprovada',
};

/** Linha da lista de inscritos do evento (só a equipe vê: tem o e-mail do piloto). */
export interface StaffRegistrationDto {
  id: string;
  raceNumber: string;
  pilot: { id: string; name: string; email: string | null };
  /** Formulário público ou cadastro manual pela secretaria. */
  source: 'PUBLIC' | 'MANUAL';
  category: { id: string; name: string };
  bike: string;
  team: string | null;
  status: RegistrationStatus;
  /** Algum Pix foi pago. Com status EXPIRED = "pago sem vaga" (a organização resolve). */
  paymentReceived: boolean;
  /** Reserva aguardando Pix: até quando. */
  holdExpiresAt: string | null;
  inspectionStatus: InspectionStatus;
  inspectedAt: string | null;
  inspectedBy: { id: string; name: string } | null;
  createdAt: string;
  /** Valor da inscrição na categoria atual, em centavos (muda na troca de categoria). */
  entryFeeCents: number;
  /**
   * Saldo de inscrição confirmada, em centavos: valor − recebido + devolvido. Positivo = falta o piloto pagar
   * (troca para categoria mais cara); negativo = o organizador deve devolver; 0 = em dia. Nulo fora de CONFIRMED.
   */
  balanceCents: number | null;
  /** Pix da diferença em aberto (gerado pelo organizador para mandar ao piloto); nulo sem cobrança em aberto. */
  /** Pix da diferença em aberto: `amountCents` é o total (diferença + taxa do Mercado Pago). */
  differencePix: { paymentId: string; amountCents: number; feeCents: number; pixCopyPaste: string; expiresAt: string } | null;
}
