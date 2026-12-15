import { createHash, randomUUID } from 'node:crypto';
import { Prisma, type PrismaClient, SETTINGS_ID } from '@mxpro/db';
import {
  DEFAULT_PAYMENT_SETTINGS,
  MANUAL_PIX_HOLD_HOURS,
  type PaymentMode,
  type PaymentSettingsDto,
  type PixChargeDto,
  buildPixBrCode,
  paymentSettingsSchema,
  readPixBrCode,
  serviceFeeCents,
} from '@mxpro/shared';
import type { MercadoPagoConfig } from '../config.ts';
import { AppError } from '../errors.ts';
import { getAccessToken } from './mercadopago/connection.service.ts';
import type { MercadoPagoOAuth } from './mercadopago/oauth-client.ts';
import { type MercadoPagoOrder, type MercadoPagoOrders, amountToCents } from './mercadopago/orders-client.ts';
import { verifyWebhookSignature } from './mercadopago/webhook-signature.ts';

/**
 * Cobranças Pix das inscrições no Mercado Pago do contratante (ADRs 0004 e 0005).
 *
 * Regra de ouro: quem diz que um Pix foi pago é o MERCADO PAGO, consultado por nós com o token do
 * vendedor (`GET /v1/orders/{id}`). O conteúdo do webhook só diz "olhe este pedido"; a tela do
 * piloto também pode pedir uma consulta. Os dois caminhos chegam em `applyOrder`, que é idempotente:
 * aplicar o mesmo estado duas vezes não muda nada.
 */

export const PROVIDER = 'mercadopago';
/** Pix manual: cobrança (BR Code estático) gerada pelo próprio RD Cronometragem na chave do organizador. */
export const MANUAL_PIX_PROVIDER = 'manual_pix';
/** Baixa manual sem cobrança (dinheiro, Pix direto): registra o pagamento conferido pela equipe. */
export const MANUAL_PROVIDER = 'manual';
/** Validade do Pix = reserva da vaga (ADR 0004). É também o mínimo aceito pelo Mercado Pago. */
export const PIX_TTL_MINUTES = 30;

/** Quanto a vaga fica reservada aguardando o pagamento, conforme a forma de recebimento. */
export function holdMsFor(mode: PaymentMode): number {
  return mode === 'MANUAL_PIX' ? MANUAL_PIX_HOLD_HOURS * 3_600_000 : PIX_TTL_MINUTES * 60_000;
}

/** Forma de recebimento e dados do Pix manual (sem linha salva: Mercado Pago). */
export async function loadPaymentSettings(db: PrismaClient | Prisma.TransactionClient): Promise<PaymentSettingsDto> {
  const s = await db.settings.findUnique({ where: { id: SETTINGS_ID } });
  if (!s) return DEFAULT_PAYMENT_SETTINGS;
  return {
    paymentMode: s.paymentMode,
    manualPixKey: s.manualPixKey,
    manualPixName: s.manualPixName,
    manualPixCity: s.manualPixCity,
    manualPixWhatsapp: s.manualPixWhatsapp,
    serviceFeePercentBp: s.serviceFeePercentBp,
    serviceFeeFixedCents: s.serviceFeeFixedCents,
  };
}

/** Taxa do Mercado Pago a somar ao valor (por dentro); no Pix manual não há taxa. */
export function mercadoPagoFee(settings: PaymentSettingsDto, amountCents: number): number {
  return serviceFeeCents(amountCents, { percentBp: settings.serviceFeePercentBp, fixedCents: settings.serviceFeeFixedCents });
}

/**
 * Código da inscrição no Pix manual: os 25 primeiros hex do id (sem hífens), em maiúsculas.
 * Determinístico: é o txid do BR Code e o que o piloto cita ao enviar o comprovante.
 */
export function registrationPixCode(registrationId: string): string {
  return registrationId.replace(/-/g, '').slice(0, 25).toUpperCase();
}
/** Tolerância de relógio do webhook (aviso mais antigo que isso é recusado: proteção contra reenvio). */
const WEBHOOK_TOLERANCE_SECONDS = 10 * 60;

export interface PixDeps {
  db: PrismaClient;
  config: MercadoPagoConfig | null;
  oauth: MercadoPagoOAuth | null;
  orders: MercadoPagoOrders | null;
  now?: () => Date;
  /** Avisos para a equipe técnica (ex.: Pix pago em duplicidade). */
  log?: PixLogger;
}

export interface PixLogger {
  warn(obj: object, msg: string): void;
}

type Outcome = 'PENDING' | 'PAID' | 'EXPIRED' | 'CANCELED' | 'REFUNDED';

/**
 * Estado do pedido no Mercado Pago → o que significa para nós (tabela de status da API de Orders).
 * Pix vencido não tem status próprio: vem como canceled/expired (ou failed/expired).
 */
export function orderOutcome(order: Pick<MercadoPagoOrder, 'status' | 'status_detail'>): Outcome {
  switch (order.status) {
    case 'processed': // accredited (ou partially_refunded: segue pago)
      return 'PAID';
    case 'refunded':
    case 'charged_back':
      return 'REFUNDED';
    case 'canceled':
    case 'failed':
      return order.status_detail === 'expired' ? 'EXPIRED' : 'CANCELED';
    default: // created, processing, action_required (aguardando a transferência)
      return 'PENDING';
  }
}

export interface PixChargeRow {
  id: string;
  registrationId: string;
  provider: string;
  status: PixChargeDto['status'];
  amountCents: number;
  feeCents: number;
  pixCopyPaste: string;
  expiresAt: Date;
}

/**
 * Cobrança → DTO da tela de pagamento. O modo vem do provider da COBRANÇA (não da configuração
 * atual): trocar a forma de recebimento não muda o que o piloto já recebeu. Chave e nome são lidos
 * do próprio BR Code (é o que o banco do piloto vai mostrar); o WhatsApp é o configurado agora.
 */
export function pixChargeDto(p: PixChargeRow, whatsapp: string | null): PixChargeDto {
  const base = {
    paymentId: p.id,
    status: p.status,
    amountCents: p.amountCents,
    feeCents: p.feeCents,
    pixCopyPaste: p.pixCopyPaste,
    expiresAt: p.expiresAt.toISOString(),
  };
  if (p.provider !== MANUAL_PIX_PROVIDER) return { ...base, mode: 'MERCADO_PAGO', manual: null };
  const fields = readPixBrCode(p.pixCopyPaste);
  return {
    ...base,
    mode: 'MANUAL_PIX',
    manual: { key: fields?.key ?? '', name: fields?.name ?? '', whatsapp, code: registrationPixCode(p.registrationId) },
  };
}

const manualPixInvalid = () =>
  new AppError(409, 'MANUAL_PIX_INVALID', 'Os dados do Pix manual estão incompletos ou inválidos. Fale com a organização do evento.');
const notPending = () => new AppError(409, 'REGISTRATION_NOT_PENDING', 'Esta inscrição não está aguardando pagamento.');
const paymentChanged = () =>
  new AppError(409, 'PAYMENT_CHANGED', 'O pagamento desta inscrição acabou de mudar. Atualize a página e confira a situação.');

/**
 * BR Code do Pix manual a partir da configuração salva, normalizada pelo mesmo schema da tela
 * Financeiro. O que não passar vira 409 `MANUAL_PIX_INVALID` (nunca 500 nem QR inválido).
 * Também serve de checagem ANTES de reservar a vaga (txid vazio).
 */
export function buildManualPix(settings: PaymentSettingsDto, amountCents: number, txid: string): { pixCopyPaste: string; whatsapp: string | null } {
  const parsed = paymentSettingsSchema.safeParse(settings);
  if (!parsed.success || parsed.data.paymentMode !== 'MANUAL_PIX') throw manualPixInvalid();
  const { manualPixKey: key, manualPixName: name, manualPixCity: city, manualPixWhatsapp: whatsapp } = parsed.data;
  try {
    return { pixCopyPaste: buildPixBrCode({ key: key ?? '', name: name ?? '', city: city ?? '', amountCents, txid }), whatsapp };
  } catch {
    throw manualPixInvalid();
  }
}

/**
 * Trava a inscrição (`FOR UPDATE`) e confere, já travada, que ela ainda aguarda pagamento: uma baixa
 * manual (ou o webhook) pode ter confirmado entre a leitura inicial e esta transação.
 */
async function lockPendingRegistration(tx: Prisma.TransactionClient, id: string): Promise<void> {
  await tx.$executeRaw`SELECT 1 FROM "registrations" WHERE "id" = ${id}::uuid FOR UPDATE`;
  const current = await tx.registration.findUniqueOrThrow({ where: { id }, select: { status: true } });
  if (current.status !== 'PENDING_PAYMENT') throw notPending();
}

/** Tira do "em aberto" uma cobrança SÓ se ela ainda estiver em aberto (nunca sobrescreve uma paga). */
async function expireOpenPayment(tx: Prisma.TransactionClient, paymentId: string): Promise<void> {
  const { count } = await tx.payment.updateMany({ where: { id: paymentId, status: 'PENDING' }, data: { status: 'EXPIRED' } });
  if (count !== 1) throw paymentChanged();
}

function requireMercadoPago(deps: PixDeps) {
  if (!deps.config || !deps.oauth || !deps.orders) {
    throw new AppError(409, 'MP_NOT_CONFIGURED', 'O pagamento por Pix ainda não está disponível. Fale com a organização do evento.');
  }
  return { config: deps.config, oauth: deps.oauth, orders: deps.orders };
}

const mpUnavailable = () =>
  new AppError(502, 'MP_UNAVAILABLE', 'Não foi possível falar com o Mercado Pago agora. Tente de novo em instantes.');

/**
 * Gera (ou devolve, se ainda vale) o Pix de uma inscrição aguardando pagamento.
 * A reserva da vaga passa a valer até o vencimento do Pix.
 */
export async function createPixCharge(deps: PixDeps, registrationId: string): Promise<PixChargeDto> {
  const { db } = deps;
  const now = deps.now?.() ?? new Date();
  const reg = await db.registration.findUnique({
    where: { id: registrationId },
    include: {
      pilot: { select: { email: true } },
      event: { select: { name: true } },
      eventCategory: { select: { category: { select: { name: true } } } },
      payments: { where: { status: 'PENDING' } },
    },
  });
  if (!reg) throw new AppError(404, 'REGISTRATION_NOT_FOUND', 'Inscrição não encontrada.');
  if (reg.status !== 'PENDING_PAYMENT') throw notPending();
  const open = reg.payments[0];
  // O Pix atual ainda vale: o mesmo QR Code (no modo em que foi gerado, mesmo que o modo tenha mudado).
  if (open && open.expiresAt > now) {
    const whatsapp = open.provider === MANUAL_PIX_PROVIDER ? (await loadPaymentSettings(db)).manualPixWhatsapp : null;
    return pixChargeDto(open, whatsapp);
  }
  if (!reg.holdExpiresAt || reg.holdExpiresAt <= now) {
    throw new AppError(409, 'HOLD_EXPIRED', 'O prazo para pagar esta inscrição terminou. Faça a inscrição de novo para gerar outro Pix.');
  }
  const settings = await loadPaymentSettings(db);
  if (settings.paymentMode === 'MANUAL_PIX') return createManualPixCharge(db, reg, open, settings, now);

  if (!reg.pilot.email) {
    throw new AppError(409, 'PILOT_WITHOUT_EMAIL', 'O piloto não tem e-mail cadastrado para gerar o Pix.');
  }
  const mp = requireMercadoPago(deps);
  const token = await getAccessToken(db, mp.config, mp.oauth, now);
  // Taxa do Mercado Pago repassada ao piloto, por dentro: o organizador recebe o valor da inscrição.
  const feeCents = mercadoPagoFee(settings, reg.entryFeeCents);

  // O id do nosso pagamento é a chave de idempotência: se a resposta se perder e o pedido for
  // repetido, o Mercado Pago devolve o MESMO Pix em vez de criar outro.
  const paymentId = randomUUID();
  let order: MercadoPagoOrder;
  try {
    order = await mp.orders.createPixOrder(token, {
      idempotencyKey: paymentId,
      externalReference: reg.id,
      amountCents: reg.entryFeeCents + feeCents,
      description: `Inscrição ${reg.eventCategory.category.name} - ${reg.event.name}`.slice(0, 120),
      payerEmail: reg.pilot.email,
      expiresInMinutes: PIX_TTL_MINUTES,
    });
  } catch {
    throw mpUnavailable();
  }
  const pixCopyPaste = order.transactions?.payments?.[0]?.payment_method?.qr_code;
  if (!pixCopyPaste) throw mpUnavailable();

  const expiresAt = new Date(now.getTime() + PIX_TTL_MINUTES * 60_000);
  const payment = await db.$transaction(async (tx) => {
    // Entre a leitura e aqui houve a chamada ao Mercado Pago: confere de novo, com a inscrição travada.
    await lockPendingRegistration(tx, reg.id);
    // Pix anterior vencido: sai de "em aberto" (o banco só aceita um em aberto por inscrição).
    if (open) await expireOpenPayment(tx, open.id);
    const created = await tx.payment.create({
      data: {
        id: paymentId,
        registrationId: reg.id,
        provider: PROVIDER,
        providerChargeId: order.id,
        amountCents: reg.entryFeeCents + feeCents,
        feeCents,
        pixCopyPaste,
        expiresAt,
        lastCheckedAt: now,
      },
    });
    await tx.registration.update({ where: { id: reg.id }, data: { holdExpiresAt: expiresAt } });
    return created;
  });
  return pixChargeDto(payment, null);
}

/**
 * Pix manual: o RD Cronometragem gera o BR Code estático com valor na chave do organizador (sem chamada
 * externa) e reserva a vaga por `MANUAL_PIX_HOLD_HOURS`. Uma cobrança `manual_pix` por inscrição
 * (`providerChargeId` = id da inscrição): renovar depois do vencimento reabre a mesma linha.
 */
async function createManualPixCharge(
  db: PrismaClient,
  reg: { id: string; entryFeeCents: number },
  open: { id: string; provider: string; providerChargeId: string } | undefined,
  settings: PaymentSettingsDto,
  now: Date,
): Promise<PixChargeDto> {
  if (!(reg.entryFeeCents > 0)) throw new Error('Pix manual só para inscrição paga (categoria gratuita já confirma).');
  const { pixCopyPaste, whatsapp } = buildManualPix(settings, reg.entryFeeCents, registrationPixCode(reg.id));

  const expiresAt = new Date(now.getTime() + holdMsFor('MANUAL_PIX'));
  const payment = await db.$transaction(async (tx) => {
    // Uma baixa manual pode ter confirmado depois da leitura inicial: confere com a inscrição travada.
    await lockPendingRegistration(tx, reg.id);
    const isOwnRow = open?.provider === MANUAL_PIX_PROVIDER && open.providerChargeId === reg.id;
    // Cobrança anterior vencida (de outro modo): sai de "em aberto" (o banco só aceita uma por inscrição).
    if (open && !isOwnRow) await expireOpenPayment(tx, open.id);
    const data = { amountCents: reg.entryFeeCents, pixCopyPaste, expiresAt, status: 'PENDING' as const, paidAt: null, lastCheckedAt: null };
    const previous = await tx.payment.findUnique({
      where: { provider_providerChargeId: { provider: MANUAL_PIX_PROVIDER, providerChargeId: reg.id } },
      select: { id: true, status: true },
    });
    // Nunca reabre cobrança já paga (seria cobrar em dobro).
    if (previous?.status === 'PAID') throw new AppError(409, 'PAYMENT_RECEIVED', 'O pagamento desta inscrição já foi recebido.');
    if (!previous) {
      const created = await tx.payment.create({ data: { registrationId: reg.id, provider: MANUAL_PIX_PROVIDER, providerChargeId: reg.id, ...data } });
      await tx.registration.update({ where: { id: reg.id }, data: { holdExpiresAt: expiresAt } });
      return created;
    }
    // Reabre só se o estado ainda for o que lemos (nunca sobrescreve uma baixa que acabou de acontecer).
    const { count } = await tx.payment.updateMany({ where: { id: previous.id, status: previous.status }, data });
    if (count !== 1) throw paymentChanged();
    await tx.registration.update({ where: { id: reg.id }, data: { holdExpiresAt: expiresAt } });
    return tx.payment.findUniqueOrThrow({ where: { id: previous.id } });
  });
  return pixChargeDto(payment, whatsapp);
}

/** Validade do Pix da diferença: o organizador manda ao piloto por WhatsApp/e-mail, então dura mais que o da inscrição. */
export const DIFFERENCE_PIX_HOURS = MANUAL_PIX_HOLD_HOURS;

/** Cobrança da diferença (`CATEGORY_DIFFERENCE`): só o que o Pix precisa saber da inscrição. */
export interface DifferenceChargeInput {
  registrationId: string;
  /** A diferença em si (sem taxa): no Mercado Pago a taxa é somada aqui. */
  amountCents: number;
  description: string;
  payerEmail: string | null;
}

/**
 * Gera o Pix da diferença de uma troca de categoria, na forma de recebimento configurada agora. Quem decide o
 * valor e se pode cobrar é o serviço da troca; aqui só a cobrança. Não reserva vaga nem muda a inscrição: ela
 * continua confirmada, e o pagamento só baixa o saldo.
 */
export async function createDifferencePixCharge(
  deps: PixDeps,
  input: DifferenceChargeInput,
  now: Date,
): Promise<{ id: string; provider: string; providerChargeId: string; amountCents: number; feeCents: number; pixCopyPaste: string; expiresAt: Date }> {
  const paymentId = randomUUID();
  const expiresAt = new Date(now.getTime() + DIFFERENCE_PIX_HOURS * 3_600_000);
  const settings = await loadPaymentSettings(deps.db);
  if (settings.paymentMode === 'MANUAL_PIX') {
    // BR Code estático na chave do organizador; o código citado no comprovante é o deste pagamento.
    const { pixCopyPaste } = buildManualPix(settings, input.amountCents, registrationPixCode(paymentId));
    return { id: paymentId, provider: MANUAL_PIX_PROVIDER, providerChargeId: paymentId, amountCents: input.amountCents, feeCents: 0, pixCopyPaste, expiresAt };
  }
  if (!input.payerEmail) throw new AppError(409, 'PILOT_WITHOUT_EMAIL', 'O piloto não tem e-mail cadastrado para gerar o Pix.');
  const mp = requireMercadoPago(deps);
  const token = await getAccessToken(deps.db, mp.config, mp.oauth, now);
  const feeCents = mercadoPagoFee(settings, input.amountCents);
  let order: MercadoPagoOrder;
  try {
    order = await mp.orders.createPixOrder(token, {
      idempotencyKey: paymentId,
      externalReference: input.registrationId,
      amountCents: input.amountCents + feeCents,
      description: input.description.slice(0, 120),
      payerEmail: input.payerEmail,
      expiresInMinutes: DIFFERENCE_PIX_HOURS * 60,
    });
  } catch {
    throw mpUnavailable();
  }
  const pixCopyPaste = order.transactions?.payments?.[0]?.payment_method?.qr_code;
  if (!pixCopyPaste) throw mpUnavailable();
  return { id: paymentId, provider: PROVIDER, providerChargeId: order.id, amountCents: input.amountCents + feeCents, feeCents, pixCopyPaste, expiresAt };
}

/** O que `applyOrder` fez (vai para o log e para os testes). */
export type ApplyResult =
  | 'unchanged'
  | 'paid'
  | 'paid-no-slot'
  | 'paid-duplicate'
  | 'expired'
  | 'canceled'
  | 'refunded'
  | 'refund-ignored'
  | 'amount-mismatch';

/**
 * Aplica o estado do pedido (lido do Mercado Pago) ao pagamento e à inscrição.
 * O pagamento fica travado (`FOR UPDATE`) durante a mudança: webhook e consulta da tela chegando
 * juntos não confirmam a inscrição duas vezes.
 */
export async function applyOrder(db: PrismaClient, paymentId: string, order: MercadoPagoOrder, now: Date, log?: PixLogger): Promise<ApplyResult> {
  const outcome = orderOutcome(order);
  const result = await db.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT 1 FROM "payments" WHERE "id" = ${paymentId}::uuid FOR UPDATE`;
    const payment = await tx.payment.findUniqueOrThrow({ where: { id: paymentId }, include: { registration: true } });
    if (payment.providerChargeId !== order.id) throw new Error('Pedido do Mercado Pago não corresponde ao pagamento.');
    await tx.payment.update({ where: { id: payment.id }, data: { lastCheckedAt: now } });
    const reg = payment.registration;
    /** Outro pagamento já recebido desta inscrição (ex.: baixa manual em dinheiro). */
    const otherPaid = () => tx.payment.count({ where: { registrationId: reg.id, status: 'PAID', id: { not: payment.id } } });
    const audit = (action: string, reason: string, after: Prisma.InputJsonObject) =>
      tx.auditLog.create({
        data: {
          entityType: 'registration',
          entityId: reg.id,
          action,
          before: { status: reg.status, paymentId: payment.id, paymentStatus: payment.status },
          after: { paymentId: payment.id, provider: payment.provider, providerChargeId: payment.providerChargeId, amountCents: payment.amountCents, ...after },
          reason,
          createdAt: now,
        },
      });

    // Pix da diferença de categoria: só muda o próprio pagamento. A inscrição continua como está (confirmada);
    // pago, o saldo baixa; estornado, o saldo volta. Nunca confirma nem cancela a inscrição.
    if (payment.purpose === 'CATEGORY_DIFFERENCE') {
      if (outcome === 'PENDING') return 'unchanged' as const;
      if (outcome === 'PAID') {
        if (payment.status === 'PAID') return 'unchanged' as const;
        const paid = amountToCents(order.total_paid_amount ?? order.total_amount ?? '');
        if (paid === null || paid < payment.amountCents) return 'amount-mismatch' as const;
        await tx.payment.update({ where: { id: payment.id }, data: { status: 'PAID', paidAt: now } });
        await audit('registration.difference.paid', 'Pix da diferença de categoria pago.', { paymentStatus: 'PAID' });
        return 'paid' as const;
      }
      if (outcome === 'REFUNDED') {
        if (payment.status === 'REFUNDED') return 'unchanged' as const;
        await tx.payment.update({ where: { id: payment.id }, data: { status: 'REFUNDED', paidAt: payment.paidAt ?? now } });
        return 'refunded' as const;
      }
      if (payment.status !== 'PENDING') return 'unchanged' as const;
      await tx.payment.update({ where: { id: payment.id }, data: { status: outcome } });
      return outcome === 'EXPIRED' ? ('expired' as const) : ('canceled' as const);
    }

    switch (outcome) {
      case 'PENDING':
        return 'unchanged' as const;

      case 'PAID': {
        if (payment.status === 'PAID') return 'unchanged' as const;
        // Confere o valor pago (nunca confirma pagamento a menor).
        const paid = amountToCents(order.total_paid_amount ?? order.total_amount ?? '');
        if (paid === null || paid < payment.amountCents) return 'amount-mismatch' as const;
        await tx.payment.update({ where: { id: payment.id }, data: { status: 'PAID', paidAt: now } });
        // Inscrição já confirmada por OUTRO pagamento (ex.: baixa manual): o piloto pagou duas vezes.
        // Registra para a organização ver (e estornar); a inscrição não muda.
        if (reg.status === 'CONFIRMED' && (await otherPaid()) > 0) {
          await audit('registration.payment.duplicate', 'Pix do Mercado Pago pago em duplicidade: a inscrição já estava confirmada por outro pagamento.', {
            paymentStatus: 'PAID',
          });
          return 'paid-duplicate' as const;
        }
        if (reg.status === 'PENDING_PAYMENT') {
          await tx.registration.update({
            where: { id: reg.id },
            data: { status: 'CONFIRMED', confirmedAt: now, holdExpiresAt: null },
          });
          return 'paid' as const;
        }
        // Pago depois de a reserva vencer (ou de a inscrição ser cancelada): decidido fora desta
        // transação, porque reocupar a vaga pode esbarrar no índice único do nº de largada.
        return reg.status === 'EXPIRED' ? ('paid-no-slot' as const) : ('paid' as const);
      }

      case 'EXPIRED':
      case 'CANCELED': {
        if (payment.status !== 'PENDING') return 'unchanged' as const;
        await tx.payment.update({ where: { id: payment.id }, data: { status: outcome } });
        const otherOpen = await tx.payment.count({ where: { registrationId: reg.id, status: 'PENDING', id: { not: payment.id } } });
        if (reg.status === 'PENDING_PAYMENT' && otherOpen === 0) {
          await tx.registration.update({ where: { id: reg.id }, data: { status: 'EXPIRED', holdExpiresAt: null } });
        }
        return outcome === 'EXPIRED' ? ('expired' as const) : ('canceled' as const);
      }

      case 'REFUNDED': {
        if (payment.status === 'REFUNDED') return 'unchanged' as const;
        await tx.payment.update({ where: { id: payment.id }, data: { status: 'REFUNDED', paidAt: payment.paidAt ?? now } });
        // Estorno de um pagamento em duplicidade: outro pagamento recebido mantém a inscrição.
        if ((await otherPaid()) > 0) {
          await audit('registration.payment.refund_ignored', 'Estorno do Mercado Pago ignorado: a inscrição tem outro pagamento recebido.', {
            paymentStatus: 'REFUNDED',
          });
          return 'refund-ignored' as const;
        }
        if (reg.status === 'CONFIRMED') await tx.registration.update({ where: { id: reg.id }, data: { status: 'CANCELED' } });
        return 'refunded' as const;
      }
    }
  });

  if (result === 'paid-duplicate' || result === 'refund-ignored') {
    log?.warn(
      { paymentId, providerChargeId: order.id, result },
      result === 'paid-duplicate'
        ? 'Pix do Mercado Pago pago em duplicidade (inscrição já confirmada por outro pagamento)'
        : 'estorno do Mercado Pago não cancelou a inscrição (há outro pagamento recebido)',
    );
  }
  if (result === 'paid-no-slot') return reinstate(db, paymentId, now);
  return result;
}

/**
 * Pix pago depois de a reserva vencer (ADR 0004): confirma se ainda houver vaga e o piloto não tiver
 * outra inscrição ativa na categoria (o nº pode repetir). Se não, a inscrição fica vencida com pagamento PAGO, o caso "pago sem vaga" que a
 * secretaria resolve (estorno ou exceção).
 */
async function reinstate(db: PrismaClient, paymentId: string, now: Date): Promise<ApplyResult> {
  const payment = await db.payment.findUniqueOrThrow({
    where: { id: paymentId },
    include: { registration: { include: { eventCategory: { select: { maxEntries: true } } } } },
  });
  const reg = payment.registration;
  if (reg.status !== 'EXPIRED') return 'paid';
  const max = reg.eventCategory.maxEntries;
  if (max !== null) {
    const taken = await db.registration.count({
      where: {
        eventCategoryId: reg.eventCategoryId,
        OR: [{ status: 'CONFIRMED' }, { status: 'PENDING_PAYMENT', holdExpiresAt: { gt: now } }],
      },
    });
    if (taken >= max) return 'paid-no-slot';
  }
  try {
    const { count } = await db.registration.updateMany({
      where: { id: reg.id, status: 'EXPIRED' },
      data: { status: 'CONFIRMED', confirmedAt: now, holdExpiresAt: null },
    });
    return count === 1 ? 'paid' : 'paid-no-slot';
  } catch (err) {
    // O piloto já tem outra inscrição ativa na categoria.
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') return 'paid-no-slot';
    throw err;
  }
}

/** Consulta o pedido no Mercado Pago e aplica. */
export async function syncPayment(deps: PixDeps, paymentId: string): Promise<ApplyResult> {
  const now = deps.now?.() ?? new Date();
  const payment = await deps.db.payment.findUniqueOrThrow({ where: { id: paymentId } });
  // Só o Mercado Pago é consultado: Pix manual / baixa manual (e os dados fictícios do seed) nunca.
  if (payment.provider !== PROVIDER) return 'unchanged';
  const mp = requireMercadoPago(deps);
  const token = await getAccessToken(deps.db, mp.config, mp.oauth, now);
  let order: MercadoPagoOrder;
  try {
    order = await mp.orders.getOrder(token, payment.providerChargeId);
  } catch {
    throw mpUnavailable();
  }
  return applyOrder(deps.db, paymentId, order, now, deps.log);
}

/**
 * Para a tela "Aguardando pagamento": consulta o Mercado Pago só se a última consulta tiver mais de
 * `minIntervalMs` (vários celulares atualizando não viram uma enxurrada de chamadas). Funciona mesmo
 * se o webhook não chegar.
 */
export async function refreshPaymentIfStale(deps: PixDeps, paymentId: string, minIntervalMs = 10_000): Promise<void> {
  const now = deps.now?.() ?? new Date();
  const { count } = await deps.db.payment.updateMany({
    where: {
      id: paymentId,
      status: 'PENDING',
      provider: PROVIDER,
      OR: [{ lastCheckedAt: null }, { lastCheckedAt: { lt: new Date(now.getTime() - minIntervalMs) } }],
    },
    data: { lastCheckedAt: now },
  });
  if (count === 1) await syncPayment(deps, paymentId);
}

export interface WebhookInput {
  headers: Record<string, string | string[] | undefined>;
  query: Record<string, unknown>;
  body: unknown;
}
/** `unknown-payment`: pedido sem pagamento no banco (outra venda da conta ou pagamento de evento excluído, ADR 0011). */
export type WebhookResult = 'processed' | 'ignored' | 'duplicate' | 'unknown-payment';

const header = (h: WebhookInput['headers'], name: string) => {
  const v = h[name];
  return Array.isArray(v) ? v[0] : v;
};
const text = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : undefined);

/**
 * Webhook do Mercado Pago (tópico "order"). Confere a assinatura, guarda o aviso (uma vez só) e
 * aplica o estado lido do Mercado Pago. Pedidos que não são nossos (outras vendas da conta) são
 * ignorados com 200, para o Mercado Pago não ficar reenviando.
 */
export async function handleWebhook(deps: PixDeps, input: WebhookInput): Promise<WebhookResult> {
  const mp = requireMercadoPago(deps);
  const now = deps.now?.() ?? new Date();
  const body = (input.body ?? {}) as { type?: unknown; data?: { id?: unknown } };
  const dataId = text(input.query['data.id']) ?? text(body.data?.id);
  const xRequestId = header(input.headers, 'x-request-id');

  const check = verifyWebhookSignature({
    xSignature: header(input.headers, 'x-signature'),
    xRequestId,
    dataId,
    secret: mp.config.webhookSecret,
    nowMs: now.getTime(),
    toleranceSeconds: WEBHOOK_TOLERANCE_SECONDS,
  });
  if (!check.ok) throw new AppError(401, 'INVALID_SIGNATURE', `Assinatura do aviso inválida (${check.reason}).`);

  const type = text(input.query['type']) ?? text(body.type);
  if (type !== 'order' || !dataId) return 'ignored';

  // Um registro por aviso (x-request-id). Aviso repetido que JÁ foi processado não é processado de
  // novo; se a primeira tentativa falhou no meio, o reenvio processa.
  const providerEventId = xRequestId ?? createHash('sha256').update(JSON.stringify(input.body ?? null)).digest('hex');
  const event = await deps.db.paymentWebhookEvent.upsert({
    where: { provider_providerEventId: { provider: PROVIDER, providerEventId } },
    create: { provider: PROVIDER, providerEventId, payload: (input.body ?? {}) as Prisma.InputJsonValue },
    update: {},
  });
  if (event.processedAt) return 'duplicate';

  const payment = await deps.db.payment.findUnique({
    where: { provider_providerChargeId: { provider: PROVIDER, providerChargeId: dataId } },
  });
  let result: WebhookResult = payment ? 'processed' : 'unknown-payment';
  if (payment) {
    try {
      await syncPayment(deps, payment.id);
    } catch (err) {
      // O evento (com o pagamento) foi excluído enquanto o aviso era processado: nada a aplicar.
      if (!isRecordNotFound(err)) throw err;
      result = 'unknown-payment';
    }
  }
  await deps.db.paymentWebhookEvent.update({ where: { id: event.id }, data: { processedAt: now } });
  return result;
}

const isRecordNotFound = (err: unknown) => err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2025';
