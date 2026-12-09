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

interface ChangeModel {
  eventCategoryId: string;
  reason: string;
}

const fail = (message: string) => ({ kind: 'category', message });

/**
 * Troca de categoria pelo organizador (o piloto se inscreveu na categoria errada). Mostra o preço da nova e,
 * na inscrição confirmada, como fica a diferença (a pagar ou a devolver) antes de confirmar. O valor final
 * quem calcula é a API; aqui é só a prévia, com os mesmos números que a lista já trouxe.
 */
@Component({
  selector: 'app-change-category-dialog',
  imports: [SignalFormField, FormField, Control, Button],
  template: `
    <dialog
      #dialog
      aria-labelledby="change-category-title"
      class="m-auto w-[min(30rem,calc(100vw-2rem))] rounded-lg border border-line bg-surface p-0 text-ink backdrop:bg-black/50"
      (close)="onClosed()"
    >
      <form novalidate class="grid gap-4 p-5" (submit)="onSubmit($event)">
        <h2 id="change-category-title" class="text-lg font-bold">Trocar a categoria de {{ row()?.pilot?.name }}</h2>
        <p class="-mt-2 text-sm text-ink-2">Nº {{ row()?.raceNumber }} • hoje em {{ row()?.category?.name }} ({{ currentFee() }})</p>
        <ui-form-field label="Nova categoria" required [error]="fieldError('eventCategoryId')">
          <select uiControl [formField]="changeForm.eventCategoryId">
            <option value="">Escolha…</option>
            @for (c of options(); track c.id) {
              <option [value]="c.id">{{ c.category.name }} - {{ fee(c.entryFeeCents) }}</option>
            }
          </select>
        </ui-form-field>
        @if (preview(); as p) {
          <p role="status" class="rounded-md border-2 px-3 py-2 text-sm font-bold" [class.border-warn]="p.tone === 'warn'" [class.border-line]="p.tone !== 'warn'">{{ p.text }}</p>
        }
        <ui-form-field label="Motivo" required hint="Fica registrado com seu nome e a data." [error]="fieldError('reason')">
          <input uiControl type="text" [formField]="changeForm.reason" />
        </ui-form-field>
        @if (error(); as message) {
          <p role="alert" class="text-sm font-bold text-danger-text">{{ message }}</p>
        }
        <div class="flex flex-wrap justify-end gap-2">
          <button uiButton type="button" variant="secondary" (click)="close()">Voltar</button>
          <button uiButton type="submit" [disabled]="busy() || changeForm().submitting()">Trocar categoria</button>
        </div>
      </form>
    </dialog>
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ChangeCategoryDialog {
  private readonly api = inject(StaffRegistrationsApi);

  readonly eventId = input.required<string>();
  /** Emite a inscrição já trocada; o pai mostra o aviso e recarrega a lista. */
  readonly changed = output<StaffRegistrationDto>();
  /** 409 (ex.: a inscrição mudou, categoria lotada): o pai recarrega para mostrar a situação real. */
  readonly conflicted = output<void>();
  private openCount = 0;

  private readonly dialog = viewChild.required<ElementRef<HTMLDialogElement>>('dialog');
  protected readonly row = signal<StaffRegistrationDto | null>(null);

  protected readonly categories = httpResource<{ categories: EventCategoryDto[] }>(() => (this.row() ? eventCategoriesUrl(this.eventId()) : undefined));
  protected readonly options = computed(() =>
    (this.categories.hasValue() ? this.categories.value().categories : [])
      .filter((c) => c.id !== this.row()?.category.id)
      .sort((a, b) => a.category.name.localeCompare(b.category.name, 'pt-BR', { numeric: true })),
  );

  protected readonly model = signal<ChangeModel>({ eventCategoryId: '', reason: '' });
  protected readonly changeForm = form(this.model, (p) => {
    validate(p.eventCategoryId, ({ value }) => (value() ? undefined : fail('Escolha a nova categoria.')));
    validate(p.reason, ({ value }) => (value().trim().length >= 3 ? undefined : fail('Informe o motivo da troca (ao menos 3 caracteres).')));
    validate(p.reason, ({ value }) => (value().trim().length <= 200 ? undefined : fail('Use no máximo 200 caracteres.')));
  });
  protected readonly busy = signal(false);
  protected readonly error = signal<string | null>(null);
  private readonly serverError = signal<{ field: keyof ChangeModel; value: string; message: string } | null>(null);

  protected fee(cents: number): string {
    return cents === 0 ? 'grátis' : formatBrl(cents);
  }
  protected readonly currentFee = computed(() => {
    const row = this.row();
    return row ? this.fee(row.entryFeeCents) : '';
  });

  /**
   * Como fica o dinheiro: confirmada, o saldo novo = saldo atual + (preço novo − preço atual);
   * aguardando pagamento, o piloto paga o preço novo (o Pix antigo deixa de valer).
   */
  protected readonly preview = computed<{ text: string; tone: 'warn' | 'idle' } | null>(() => {
    const row = this.row();
    const target = this.options().find((c) => c.id === this.model().eventCategoryId);
    if (!row || !target) return null;
    if (row.status !== 'CONFIRMED') {
      return { text: `O piloto vai pagar ${this.fee(target.entryFeeCents)} (o Pix gerado antes deixa de valer).`, tone: 'idle' };
    }
    const balance = (row.balanceCents ?? 0) + target.entryFeeCents - row.entryFeeCents;
    if (balance > 0) return { text: `Depois da troca, falta o piloto pagar ${formatBrl(balance)}.`, tone: 'warn' };
    if (balance < 0) return { text: `Depois da troca, você deve devolver ${formatBrl(-balance)} ao piloto.`, tone: 'warn' };
    return { text: 'Sem diferença de valor.', tone: 'idle' };
  });

  protected fieldError(name: keyof ChangeModel): string | null {
    const server = this.serverError();
    if (server && server.field === name && server.value === this.model()[name]) return server.message;
    const state = this.changeForm[name]();
    return state.touched() ? (state.errors()[0]?.message ?? null) : null;
  }

  open(row: StaffRegistrationDto): void {
    this.openCount += 1;
    this.busy.set(false);
    this.row.set(row);
    this.model.set({ eventCategoryId: '', reason: '' });
    this.changeForm().reset();
    this.error.set(null);
    this.serverError.set(null);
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
    void submit(this.changeForm, async () => {
      const m = this.model();
      const opening = this.openCount;
      this.busy.set(true);
      this.error.set(null);
      try {
        const updated = await this.api.changeCategory(this.eventId(), row.id, { eventCategoryId: m.eventCategoryId, reason: m.reason.trim() });
        if (opening === this.openCount) this.close();
        this.changed.emit(updated);
      } catch (err) {
        if (err instanceof HttpErrorResponse && err.status === 409) this.conflicted.emit();
        if (opening !== this.openCount) return undefined;
        const problem = toApiProblem(err);
        const field = (['eventCategoryId', 'reason'] as const).find((f) => problem.fields[f]);
        if (field) this.serverError.set({ field, value: m[field], message: problem.fields[field]! });
        else this.error.set(problem.message);
      } finally {
        this.busy.set(false);
      }
      return undefined;
    });
  }
}
