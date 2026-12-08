import { HttpErrorResponse, httpResource } from '@angular/common/http';
import { ChangeDetectionStrategy, Component, type ElementRef, computed, inject, input, output, signal, viewChild } from '@angular/core';
import { FormField as SignalFormField, form, submit, validate } from '@angular/forms/signals';
import { type EventCategoryDto, type StaffRegistrationDto } from '@mxpro/shared';
import { toApiProblem } from '../../../../core/http/api-problem';
import { formatBrl } from '../../../../shared/format/money';
import { Button } from '../../../../shared/ui/button/button';
import { Control, FormField } from '../../../../shared/ui/form-field/form-field';
import { eventCategoriesUrl } from '../../events/events-api';
import { StaffRegistrationsApi } from '../staff-registrations-api';

/** Motivo sugerido: a secretaria só edita se precisar (a API exige de 3 a 200 caracteres). */
export const DEFAULT_PAYMENT_REASON = 'Comprovante conferido';

interface ReasonModel {
  reason: string;
}

const fail = (message: string) => ({ kind: 'reason', message });

/**
 * Baixa manual de pagamento (Pix manual, dinheiro, pago por fora). Mostra piloto, categoria e valor,
 * pede o motivo (que vai para a auditoria) e chama a API. Mesmo padrão do `ManualRegistrationDialog`:
 * quem fecha o diálogo e recarrega a lista é o pai, ao receber `confirmed`.
 *
 * O valor não vem na lista de inscritos: sai da categoria do evento (busca só com o diálogo aberto).
 */
@Component({
  selector: 'app-confirm-payment-dialog',
  imports: [SignalFormField, FormField, Control, Button],
  template: `
    <dialog
      #dialog
      aria-labelledby="confirm-payment-title"
      class="m-auto w-[min(28rem,calc(100vw-2rem))] rounded-lg border border-line bg-surface p-0 text-ink backdrop:bg-black/50"
      (close)="onClosed()"
    >
      <!-- O conteúdo existe antes do showModal(): assim o título nomeia o diálogo e o foco cai no motivo. -->
      <form novalidate class="grid gap-4 p-5" (submit)="onSubmit($event)">
          <h2 id="confirm-payment-title" class="text-lg font-bold">Confirmar pagamento</h2>
          <dl class="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1 text-sm">
            <dt class="text-ink-2">Piloto</dt>
            <dd class="font-bold">{{ row()?.pilot.name }} (nº {{ row()?.raceNumber }})</dd>
            <dt class="text-ink-2">Categoria</dt>
            <dd>{{ row()?.category.name }}</dd>
            <dt class="text-ink-2">Valor</dt>
            <dd class="font-bold">{{ amount() ?? '…' }}</dd>
          </dl>
          <p class="rounded-md border-2 border-warn px-3 py-2 text-sm font-bold">Confira o comprovante antes de confirmar.</p>
          <ui-form-field label="Motivo" required hint="Fica registrado com seu nome e a data." [error]="reasonError()">
            <textarea uiControl autofocus rows="3" [formField]="reasonForm.reason"></textarea>
          </ui-form-field>
          @if (error(); as message) {
            <p role="alert" class="text-sm font-bold text-danger-text">{{ message }}</p>
          }
          <div class="flex flex-wrap justify-end gap-2">
            <button uiButton type="button" variant="secondary" (click)="close()">Voltar</button>
            <button uiButton type="submit" [disabled]="busy() || reasonForm().submitting()">Confirmar pagamento</button>
          </div>
      </form>
    </dialog>
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ConfirmPaymentDialog {
  private readonly api = inject(StaffRegistrationsApi);

  readonly eventId = input.required<string>();
  /** Emite a inscrição já confirmada; o pai mostra o aviso e recarrega a lista. */
  readonly confirmed = output<StaffRegistrationDto>();
  /** A API recusou com 409 (ex.: outra pessoa já confirmou): o pai recarrega para mostrar a situação real. */
  readonly conflicted = output<void>();
  /** Identifica a abertura atual: resposta de uma abertura anterior não mexe no diálogo novo. */
  private openCount = 0;

  private readonly dialog = viewChild.required<ElementRef<HTMLDialogElement>>('dialog');
  protected readonly row = signal<StaffRegistrationDto | null>(null);

  protected readonly categories = httpResource<{ categories: EventCategoryDto[] }>(() =>
    this.row() ? eventCategoriesUrl(this.eventId()) : undefined,
  );
  protected readonly amount = computed(() => {
    const fee = this.categories.hasValue() ? this.categories.value().categories.find((c) => c.id === this.row()?.category.id)?.entryFeeCents : undefined;
    return fee === undefined ? null : formatBrl(fee);
  });

  protected readonly model = signal<ReasonModel>({ reason: DEFAULT_PAYMENT_REASON });
  protected readonly reasonForm = form(this.model, (p) => {
    validate(p.reason, ({ value }) => (value().trim().length >= 3 ? undefined : fail('Informe o motivo da baixa (ao menos 3 caracteres).')));
    validate(p.reason, ({ value }) => (value().trim().length <= 200 ? undefined : fail('Use no máximo 200 caracteres.')));
  });
  protected readonly busy = signal(false);
  protected readonly error = signal<string | null>(null);
  private readonly serverReason = signal<{ reason: string; message: string } | null>(null);

  protected reasonError(): string | null {
    const server = this.serverReason();
    if (server && server.reason === this.model().reason) return server.message;
    const state = this.reasonForm.reason();
    return state.touched() ? (state.errors()[0]?.message ?? null) : null;
  }

  open(row: StaffRegistrationDto): void {
    this.openCount += 1;
    this.busy.set(false);
    this.row.set(row);
    this.model.set({ reason: DEFAULT_PAYMENT_REASON });
    this.reasonForm().reset();
    this.error.set(null);
    this.serverReason.set(null);
    this.dialog().nativeElement.showModal();
  }

  close(): void {
    this.dialog().nativeElement.close();
  }

  protected onClosed(): void {
    this.row.set(null);
  }

  protected onSubmit(event: Event): void {
    event.preventDefault();
    const row = this.row();
    if (!row) return;
    void submit(this.reasonForm, async () => {
      const reason = this.model().reason;
      const opening = this.openCount;
      this.busy.set(true);
      this.error.set(null);
      try {
        const updated = await this.api.confirmPayment(this.eventId(), row.id, { reason: reason.trim() });
        if (opening === this.openCount) this.close(); // fecha antes: o foco volta ao pai, que o move para a busca
        this.confirmed.emit(updated);
      } catch (err) {
        if (err instanceof HttpErrorResponse && err.status === 409) this.conflicted.emit();
        if (opening !== this.openCount) return undefined;
        const problem = toApiProblem(err);
        const fieldMessage = problem.fields['reason'];
        if (fieldMessage) this.serverReason.set({ reason: this.model().reason, message: fieldMessage });
        // 409 (já confirmada, sem vaga…): a mensagem da API explica o que houve.
        else this.error.set(problem.message);
      } finally {
        this.busy.set(false);
      }
      return undefined;
    });
  }
}
