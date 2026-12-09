import { httpResource } from '@angular/common/http';
import { ChangeDetectionStrategy, Component, computed, inject, input, linkedSignal, signal } from '@angular/core';
import { FormField as SignalFormField, form, submit, validate } from '@angular/forms/signals';
import {
  MP_CONNECT_RESULTS,
  type MercadoPagoConnectResult,
  type MercadoPagoConnectionDto,
  type PaymentMode,
  type PaymentSettingsDto,
  MAX_SERVICE_FEE_FIXED_CENTS,
  MAX_SERVICE_FEE_PERCENT_BP,
  serviceFeeCents,
} from '@mxpro/shared';
import { SessionService } from '../../../core/auth/session.service';
import { toApiProblem } from '../../../core/http/api-problem';
import { centsToInput, formatBrl, parseBrl } from '../../../shared/format/money';
import { Button } from '../../../shared/ui/button/button';
import { Card } from '../../../shared/ui/card/card';
import { Control, FormField } from '../../../shared/ui/form-field/form-field';
import { ConfirmDialog } from '../../../shared/ui/confirm-dialog/confirm-dialog';
import { StatusBadge } from '../../../shared/ui/status-badge/status-badge';
import { ToastService } from '../../../shared/ui/toast/toast.service';
import { EXTERNAL_NAVIGATION, MERCADO_PAGO_URL, PAYMENT_SETTINGS_URL, PaymentsApi } from './payments-api';

/** Mensagem para cada resultado do retorno do Mercado Pago (?mercadopago=…). */
const RESULT_MESSAGES: Record<MercadoPagoConnectResult, { tone: 'ok' | 'warn' | 'danger'; text: string }> = {
  conectado: { tone: 'ok', text: 'Conta do Mercado Pago conectada. Os Pix das inscrições vão cair nela.' },
  negado: { tone: 'warn', text: 'A conexão foi cancelada no Mercado Pago. Nada foi alterado.' },
  expirado: { tone: 'warn', text: 'O pedido de conexão venceu ou já foi usado. Clique em "Conectar Mercado Pago" de novo.' },
  sessao: { tone: 'warn', text: 'Sua sessão terminou durante a conexão. Entre de novo como organizador e clique em "Conectar Mercado Pago".' },
  falha: { tone: 'danger', text: 'O Mercado Pago não confirmou a conexão. Tente de novo em instantes.' },
  'nao-configurado': { tone: 'danger', text: 'A integração com o Mercado Pago ainda não foi configurada no servidor.' },
};

/** Campos do formulário de recebimento (texto; vazio = "não informado"). */
interface ReceivingFormModel {
  paymentMode: PaymentMode;
  manualPixKey: string;
  manualPixName: string;
  manualPixCity: string;
  manualPixWhatsapp: string;
  /** Percentual da taxa do Mercado Pago, ex.: "0,99". */
  serviceFeePercent: string;
  /** Valor fixo da taxa em reais, ex.: "0,40". */
  serviceFeeFixed: string;
}

/**
 * Percentual com até 2 casas ("0,99") ↔ centésimos de ponto (99). É a mesma conta de reais ↔ centavos,
 * então reaproveita o parser de dinheiro (só texto e inteiros, sem float).
 */
const parsePercentBp = (text: string): number | null => (text.trim() === '' ? 0 : parseBrl(text.replace('%', '')));
const parseFixedCents = (text: string): number | null => (text.trim() === '' ? 0 : parseBrl(text));
const feeError = (message: string) => ({ kind: 'service-fee', message });
/** Exemplo mostrado ao lado da taxa. */
const EXAMPLE_FEE_BASE_CENTS = 15_000;

const EMPTY_SETTINGS: PaymentSettingsDto = {
  paymentMode: 'MERCADO_PAGO',
  manualPixKey: null,
  manualPixName: null,
  manualPixCity: null,
  manualPixWhatsapp: null,
  serviceFeePercentBp: 0,
  serviceFeeFixedCents: 0,
};

const toFormModel = (s: PaymentSettingsDto): ReceivingFormModel => ({
  paymentMode: s.paymentMode,
  manualPixKey: s.manualPixKey ?? '',
  manualPixName: s.manualPixName ?? '',
  manualPixCity: s.manualPixCity ?? '',
  manualPixWhatsapp: s.manualPixWhatsapp ?? '',
  serviceFeePercent: centsToInput(s.serviceFeePercentBp),
  serviceFeeFixed: centsToInput(s.serviceFeeFixedCents),
});

const DATE = new Intl.DateTimeFormat('pt-BR', { dateStyle: 'short', timeStyle: 'short', timeZone: 'America/Sao_Paulo' });

/**
 * Financeiro (/painel/financeiro). Por enquanto: a conta do Mercado Pago que recebe os Pix das
 * inscrições, conectada por OAuth (ADR 0005). Conciliação, estornos e baixas manuais vêm depois.
 */
@Component({
  selector: 'app-finance-page',
  imports: [SignalFormField, Button, Card, ConfirmDialog, Control, FormField, StatusBadge],
  templateUrl: './finance-page.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class FinancePage {
  private readonly api = inject(PaymentsApi);
  private readonly toasts = inject(ToastService);
  private readonly navigate = inject(EXTERNAL_NAVIGATION);
  private readonly session = inject(SessionService);

  /** Resultado do retorno do OAuth, vindo da URL (?mercadopago=conectado). */
  readonly mercadopago = input<string>();

  protected readonly isOrganizer = computed(() => this.session.user()?.role === 'ORGANIZER');
  /** Só o organizador vê a conta (a API recusa os demais); para os outros, nem busca. */
  protected readonly connection = httpResource<MercadoPagoConnectionDto>(() => (this.isOrganizer() ? MERCADO_PAGO_URL : undefined));

  // ─── Forma de recebimento ───
  protected readonly settings = httpResource<PaymentSettingsDto>(() => (this.isOrganizer() ? PAYMENT_SETTINGS_URL : undefined));

  /**
   * `linkedSignal`: um signal gravável (o formulário escreve nele) que também se RECALCULA sempre que a
   * origem muda. Aqui a origem é a configuração salva: ao carregar (ou recarregar), o formulário volta a
   * refletir o que está no servidor. Alternativa: um `effect` que copia o valor para um `signal`; o
   * `linkedSignal` faz isso de forma declarativa, sem efeito colateral.
   */
  protected readonly model = linkedSignal<ReceivingFormModel>(() =>
    toFormModel(this.settings.hasValue() ? this.settings.value() : EMPTY_SETTINGS),
  );
  protected readonly receivingForm = form(this.model, (p) => {
    validate(p.serviceFeePercent, ({ value }) => {
      const bp = parsePercentBp(value());
      if (bp === null) return feeError('Use um número com até 2 casas, ex.: 0,99.');
      return bp > MAX_SERVICE_FEE_PERCENT_BP ? feeError('Use no máximo 20%.') : undefined;
    });
    validate(p.serviceFeeFixed, ({ value }) => {
      const cents = parseFixedCents(value());
      if (cents === null) return feeError('Use um valor em reais, ex.: 0,40.');
      return cents > MAX_SERVICE_FEE_FIXED_CENTS ? feeError('Use no máximo R$ 100,00.') : undefined;
    });
  });

  /** "Inscrição de R$ 150,00 → o piloto paga R$ 151,50 e você recebe R$ 150,00." */
  protected readonly feeExample = computed(() => {
    const m = this.model();
    const percentBp = parsePercentBp(m.serviceFeePercent);
    const fixedCents = parseFixedCents(m.serviceFeeFixed);
    if (percentBp === null || fixedCents === null || percentBp > MAX_SERVICE_FEE_PERCENT_BP || (percentBp === 0 && fixedCents === 0)) return null;
    const total = EXAMPLE_FEE_BASE_CENTS + serviceFeeCents(EXAMPLE_FEE_BASE_CENTS, { percentBp, fixedCents });
    return `Ex.: inscrição de ${formatBrl(EXAMPLE_FEE_BASE_CENTS)}: o piloto paga ${formatBrl(total)} e você recebe ${formatBrl(EXAMPLE_FEE_BASE_CENTS)}.`;
  });
  protected readonly saving = signal(false);
  protected readonly saveError = signal<string | null>(null);
  /** Erros por campo devolvidos pela API, com o valor recusado: o erro some quando o usuário edita o campo. */
  protected readonly serverErrors = signal<Record<string, { message: string; value: string }>>({});

  protected fieldError(name: keyof ReceivingFormModel): string | null {
    const e = this.serverErrors()[name];
    if (e && e.value === this.model()[name]) return e.message;
    const state = this.receivingForm[name]();
    return state.touched() ? (state.errors()[0]?.message ?? null) : null;
  }

  /**
   * Manda TODOS os campos junto com o modo: na API, campo omitido significa "manter o que está salvo",
   * então o que a tela mostra é exatamente o que fica salvo (vazio limpa o campo).
   */
  protected save(event: Event): void {
    event.preventDefault();
    void submit(this.receivingForm, async () => {
      const m = this.model();
      this.saving.set(true);
      this.saveError.set(null);
      this.serverErrors.set({});
      try {
        const saved = await this.api.savePaymentSettings({
          paymentMode: m.paymentMode,
          manualPixKey: m.manualPixKey.trim(),
          manualPixName: m.manualPixName.trim(),
          manualPixCity: m.manualPixCity.trim(),
          manualPixWhatsapp: m.manualPixWhatsapp.trim(),
          // Validados no formulário (submit só chega aqui sem erro).
          serviceFeePercentBp: parsePercentBp(m.serviceFeePercent) ?? 0,
          serviceFeeFixedCents: parseFixedCents(m.serviceFeeFixed) ?? 0,
        });
        this.settings.set(saved);
        this.toasts.show('Forma de recebimento salva.', { tone: 'ok' });
      } catch (err) {
        const problem = toApiProblem(err);
        const rejected: Record<string, { message: string; value: string }> = {};
        // Os campos da taxa têm outro nome na API (centésimos/centavos); o erro volta para o campo da tela.
        const apiToForm: Record<string, keyof ReceivingFormModel> = { serviceFeePercentBp: 'serviceFeePercent', serviceFeeFixedCents: 'serviceFeeFixed' };
        for (const [field, message] of Object.entries(problem.fields)) {
          const name = apiToForm[field] ?? field;
          if (name in m) rejected[name] = { message, value: m[name as keyof ReceivingFormModel] };
        }
        this.serverErrors.set(rejected);
        this.saveError.set(problem.message);
      } finally {
        this.saving.set(false);
      }
      return undefined;
    });
  }

  protected readonly result = computed(() => {
    const value = this.mercadopago();
    return (MP_CONNECT_RESULTS as readonly string[]).includes(value ?? '') ? RESULT_MESSAGES[value as MercadoPagoConnectResult] : null;
  });

  protected readonly account = computed(() => {
    const a = this.connection.value()?.account;
    return a && {
      ...a,
      connectedAt: DATE.format(new Date(a.connectedAt)),
      expiresAt: DATE.format(new Date(a.expiresAt)),
    };
  });

  protected readonly busy = signal(false);
  protected readonly error = signal<string | null>(null);

  /** Pede a URL de autorização à API e leva o organizador ao Mercado Pago. */
  protected async connect(): Promise<void> {
    this.busy.set(true);
    this.error.set(null);
    try {
      const { authorizationUrl } = await this.api.startMercadoPagoConnection();
      this.navigate(authorizationUrl);
    } catch (err) {
      this.error.set(toApiProblem(err).message);
      this.busy.set(false);
    }
  }

  protected async disconnect(): Promise<void> {
    this.busy.set(true);
    this.error.set(null);
    try {
      await this.api.disconnectMercadoPago();
      this.connection.reload();
      this.toasts.show('Conta do Mercado Pago desconectada.', { tone: 'ok' });
    } catch (err) {
      this.error.set(toApiProblem(err).message);
    } finally {
      this.busy.set(false);
    }
  }
}
