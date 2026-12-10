import { HttpErrorResponse } from '@angular/common/http';
import { ChangeDetectionStrategy, Component, type ElementRef, computed, inject, input, output, signal, viewChild } from '@angular/core';
import { FormField as SignalFormField, form, submit, validate } from '@angular/forms/signals';
import { type StaffRegistrationDto, formatWhatsapp } from '@mxpro/shared';
import { toApiProblem } from '../../../../core/http/api-problem';
import { formatEventDayTime } from '../../../../shared/format/date-time';
import { formatBrl } from '../../../../shared/format/money';
import { Button } from '../../../../shared/ui/button/button';
import { Control, FormField } from '../../../../shared/ui/form-field/form-field';
import { StaffRegistrationsApi } from '../staff-registrations-api';
import { differenceMessage, mailtoUrl, whatsappUrl } from './difference-contact';

interface ReasonModel {
  reason: string;
}

const fail = (message: string) => ({ kind: 'reason', message });

/**
 * Diferença de valor depois da troca de categoria (saldo da inscrição confirmada).
 * - A pagar: o organizador gera o Pix da diferença e manda ao piloto (WhatsApp ou e-mail, com a mensagem pronta);
 *   ou a equipe dá baixa no que recebeu por fora.
 * - A devolver: o organizador devolve por fora e registra aqui.
 * Toda baixa e devolução pede motivo (auditoria). O diálogo fica aberto ao gerar o Pix, para copiar e enviar.
 */
@Component({
  selector: 'app-difference-dialog',
  imports: [SignalFormField, FormField, Control, Button],
  template: `
    <dialog
      #dialog
      aria-labelledby="difference-title"
      class="m-auto w-[min(32rem,calc(100vw-2rem))] rounded-lg border border-line bg-surface p-0 text-ink backdrop:bg-black/50"
      (close)="onClosed()"
    >
      @if (row(); as r) {
        <div class="grid gap-4 p-5">
          <h2 id="difference-title" class="text-lg font-bold">Diferença de categoria</h2>
          <p class="-mt-2 text-sm text-ink-2">
            {{ r.pilot.name }} • nº {{ r.raceNumber }} • {{ r.category.name }}{{ r.whatsapp ? ' • WhatsApp ' + phone(r.whatsapp) : '' }}
          </p>

          @if (toPay() > 0) {
            <p class="rounded-md border-2 border-warn px-3 py-2 font-bold">Falta o piloto pagar {{ brl(toPay()) }}.</p>
            @if (r.differencePix; as pix) {
              <div class="grid gap-2">
                <label for="difference-pix-code" class="text-sm font-bold">Pix copia e cola ({{ brl(pix.amountCents) }}{{ pix.feeCents > 0 ? ' com ' + brl(pix.feeCents) + ' de taxa' : '' }}, vale até {{ when(pix.expiresAt) }})</label>
                <textarea id="difference-pix-code" readonly rows="3" class="w-full rounded-md border border-control bg-surface p-2 font-mono text-xs break-all">{{ pix.pixCopyPaste }}</textarea>
                <div class="flex flex-wrap gap-2">
                  <button uiButton type="button" size="sm" variant="secondary" (click)="copy(pix.pixCopyPaste)">Copiar Pix</button>
                  <a uiButton size="sm" variant="secondary" target="_blank" rel="noopener" [href]="whatsapp()">Enviar por WhatsApp</a>
                  @if (mailto(); as link) {
                    <a uiButton size="sm" variant="secondary" [href]="link">Enviar por e-mail</a>
                  }
                </div>
              </div>
            } @else if (isOrganizer()) {
              <button uiButton type="button" [disabled]="busy()" (click)="generatePix()">Gerar Pix da diferença</button>
            } @else {
              <p class="text-sm text-ink-2">O organizador gera o Pix da diferença para enviar ao piloto.</p>
            }
          } @else if (toRefund() > 0) {
            <p class="rounded-md border-2 border-warn px-3 py-2 font-bold">Devolver {{ brl(toRefund()) }} ao piloto.</p>
            @if (!isOrganizer()) {
              <p class="text-sm text-ink-2">Quem devolve e registra é o organizador.</p>
            }
          } @else {
            <p class="text-sm text-ink-2">Sem diferença: a inscrição está em dia.</p>
          }

          @if (canRegister()) {
            <form novalidate class="grid gap-3 border-t border-line pt-4" (submit)="onSubmit($event)">
              <ui-form-field
                [label]="toPay() > 0 ? 'Recebeu a diferença por fora? Motivo' : 'Motivo da devolução'"
                required
                hint="Fica registrado com seu nome e a data."
                [error]="reasonError()"
              >
                <input uiControl type="text" [formField]="reasonForm.reason" />
              </ui-form-field>
              <div class="flex justify-end">
                <button uiButton type="submit" [disabled]="busy() || reasonForm().submitting()">
                  {{ toPay() > 0 ? 'Registrar recebimento' : 'Registrar devolução' }}
                </button>
              </div>
            </form>
          }

          @if (error(); as message) {
            <p role="alert" class="text-sm font-bold text-danger-text">{{ message }}</p>
          }
          <div class="flex justify-end">
            <button uiButton type="button" variant="secondary" (click)="close()">Fechar</button>
          </div>
        </div>
      }
    </dialog>
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class DifferenceDialog {
  private readonly api = inject(StaffRegistrationsApi);

  readonly eventId = input.required<string>();
  readonly eventName = input.required<string>();
  /** Fuso do evento: a validade do Pix aparece nele. */
  readonly timeZone = input.required<string>();
  /** Gerar Pix e registrar devolução são do organizador; a baixa do recebido também é da secretaria. */
  readonly isOrganizer = input(false);
  /** Emite a inscrição atualizada (Pix gerado, recebido, devolvido); o pai troca a linha na lista. */
  readonly updated = output<StaffRegistrationDto>();
  /** 409 (o saldo mudou): o pai recarrega a lista. */
  readonly conflicted = output<void>();
  private openCount = 0;

  private readonly dialog = viewChild.required<ElementRef<HTMLDialogElement>>('dialog');
  protected readonly row = signal<StaffRegistrationDto | null>(null);

  protected readonly toPay = computed(() => Math.max(this.row()?.balanceCents ?? 0, 0));
  protected readonly toRefund = computed(() => Math.max(-(this.row()?.balanceCents ?? 0), 0));
  protected readonly canRegister = computed(() => this.toPay() > 0 || (this.toRefund() > 0 && this.isOrganizer()));

  private readonly message = computed(() => {
    const r = this.row();
    const pix = r?.differencePix;
    if (!r || !pix) return '';
    return differenceMessage({
      pilotName: r.pilot.name,
      pilotEmail: r.pilot.email,
      eventName: this.eventName(),
      categoryName: r.category.name,
      amountCents: pix.amountCents,
      feeCents: pix.feeCents,
      pixCopyPaste: pix.pixCopyPaste,
    });
  });
  protected readonly whatsapp = computed(() => whatsappUrl(this.message(), this.row()?.whatsapp ?? null));
  protected readonly phone = formatWhatsapp;
  protected readonly mailto = computed(() => {
    const email = this.row()?.pilot.email;
    return email ? mailtoUrl(email, `Diferença de categoria - ${this.eventName()}`, this.message()) : null;
  });

  protected readonly model = signal<ReasonModel>({ reason: '' });
  protected readonly reasonForm = form(this.model, (p) => {
    validate(p.reason, ({ value }) => (value().trim().length >= 3 ? undefined : fail('Informe o motivo (ao menos 3 caracteres).')));
    validate(p.reason, ({ value }) => (value().trim().length <= 200 ? undefined : fail('Use no máximo 200 caracteres.')));
  });
  protected readonly busy = signal(false);
  protected readonly error = signal<string | null>(null);

  protected reasonError(): string | null {
    const state = this.reasonForm.reason();
    return state.touched() ? (state.errors()[0]?.message ?? null) : null;
  }

  protected brl(cents: number): string {
    return formatBrl(cents);
  }
  protected when(iso: string): string {
    return formatEventDayTime(iso, this.timeZone());
  }

  open(row: StaffRegistrationDto): void {
    this.openCount += 1;
    this.busy.set(false);
    this.row.set(row);
    this.model.set({ reason: '' });
    this.reasonForm().reset();
    this.error.set(null);
    this.dialog().nativeElement.showModal();
  }

  close(): void {
    this.dialog().nativeElement.close();
  }

  protected onClosed(): void {
    this.row.set(null);
  }

  protected async copy(text: string): Promise<void> {
    try {
      // navigator.clipboard pode não existir (http, navegador antigo) ou ser negado: o texto continua à vista.
      await navigator.clipboard.writeText(text);
      this.error.set(null);
    } catch {
      this.error.set('Não foi possível copiar. Selecione o código e copie manualmente.');
    }
  }

  protected async generatePix(): Promise<void> {
    const row = this.row();
    if (!row) return;
    await this.run(() => this.api.createDifferencePix(this.eventId(), row.id), false);
  }

  protected onSubmit(event: Event): void {
    event.preventDefault();
    const row = this.row();
    if (!row) return;
    void submit(this.reasonForm, async () => {
      const body = { reason: this.model().reason.trim() };
      const paying = this.toPay() > 0;
      await this.run(() => (paying ? this.api.receiveDifference(this.eventId(), row.id, body) : this.api.refundDifference(this.eventId(), row.id, body)), true);
      return undefined;
    });
  }

  /** Chama a API; com sucesso troca a linha (o diálogo mostra o Pix novo) ou fecha, conforme `closeOnSuccess`. */
  private async run(call: () => Promise<StaffRegistrationDto>, closeOnSuccess: boolean): Promise<void> {
    const opening = this.openCount;
    this.busy.set(true);
    this.error.set(null);
    try {
      const updated = await call();
      this.updated.emit(updated);
      if (opening !== this.openCount) return;
      if (closeOnSuccess) this.close();
      else this.row.set(updated);
    } catch (err) {
      if (err instanceof HttpErrorResponse && err.status === 409) this.conflicted.emit();
      if (opening === this.openCount) this.error.set(toApiProblem(err).message);
    } finally {
      if (opening === this.openCount) this.busy.set(false);
    }
  }
}
