import { ChangeDetectionStrategy, Component, type ElementRef, computed, input, output, signal, viewChild } from '@angular/core';
import { FormField as SignalFormField, form, validate } from '@angular/forms/signals';
import { Button } from '../../../../shared/ui/button/button';
import { Control, FormField } from '../../../../shared/ui/form-field/form-field';

let nextId = 0;

/**
 * Diálogo de ação com motivo obrigatório (correções, vínculo, descarte, reabrir). O motivo tem contador
 * e mínimo; o que mais a ação precisar (tempo da penalidade, piloto, evento) vem projetado pelo pai
 * no `<ng-content />`, e o pai diz se essa parte está válida por `extraValid`.
 *
 * O diálogo não chama a API: emite `confirmed` com o motivo e o pai fecha (`close()`) quando der certo.
 * Assim, num erro o motivo digitado continua ali para tentar de novo. `busy` desabilita o confirmar
 * enquanto a chamada não volta (cada POST grava um evento novo: dois cliques seriam duas correções).
 */
@Component({
  selector: 'app-reason-dialog',
  imports: [SignalFormField, FormField, Control, Button],
  template: `
    <dialog
      #dialog
      [attr.aria-labelledby]="headingId"
      class="m-auto w-[min(34rem,calc(100vw-2rem))] rounded-lg border border-line bg-surface p-0 text-ink backdrop:bg-black/50"
      (close)="closed.emit()"
    >
      <form novalidate class="grid gap-4 p-5" (submit)="onSubmit($event)">
        <h2 [id]="headingId" class="text-lg font-bold">{{ heading() }}</h2>
        <ng-content />
        <ui-form-field label="Motivo" required [hint]="hint()">
          <textarea uiControl rows="3" [formField]="reasonForm.reason"></textarea>
        </ui-form-field>
        <p class="-mt-3 text-right text-xs" [class.text-danger-text]="!reasonValid()" [class.text-ink-2]="reasonValid()">
          {{ length() }}/{{ maxLength() }} • mínimo de {{ minLength() }} caracteres
        </p>
        <div class="flex flex-wrap justify-end gap-2">
          <button uiButton type="button" variant="secondary" (click)="close()">Cancelar</button>
          <button uiButton type="submit" [variant]="tone()" [disabled]="busy() || !canConfirm()">{{ confirmLabel() }}</button>
        </div>
      </form>
    </dialog>
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ReasonDialog {
  readonly heading = input.required<string>();
  readonly confirmLabel = input.required<string>();
  readonly minLength = input(5);
  readonly maxLength = input(200);
  readonly hint = input('Este motivo aparece no PDF público.');
  readonly tone = input<'primary' | 'danger'>('primary');
  /** true enquanto a chamada do pai está pendente. */
  readonly busy = input(false);
  /** Os campos projetados pelo pai estão válidos? */
  readonly extraValid = input(true);

  /** Motivo já sem espaços nas pontas. */
  readonly confirmed = output<string>();
  readonly closed = output<void>();

  protected readonly headingId = `app-reason-${nextId++}`;
  private readonly dialog = viewChild.required<ElementRef<HTMLDialogElement>>('dialog');

  // Signal Forms: o modelo é um signal comum; `form()` cria o estado do campo (valor, erros, válido).
  private readonly model = signal({ reason: '' });
  protected readonly reasonForm = form(this.model, (p) => {
    validate(p.reason, ({ value }) => {
      const n = value().trim().length;
      if (n < this.minLength()) return { kind: 'min', message: `Informe o motivo (mínimo de ${this.minLength()} caracteres).` };
      if (n > this.maxLength()) return { kind: 'max', message: `O motivo deve ter até ${this.maxLength()} caracteres.` };
      return undefined;
    });
  });
  protected readonly length = computed(() => this.model().reason.trim().length);
  protected readonly reasonValid = computed(() => this.reasonForm.reason().valid());
  protected readonly canConfirm = computed(() => this.reasonValid() && this.extraValid());

  /** Abre com o motivo em branco. */
  open(): void {
    this.model.set({ reason: '' });
    this.reasonForm().reset();
    this.dialog().nativeElement.showModal();
  }

  close(): void {
    this.dialog().nativeElement.close();
  }

  protected onSubmit(event: Event): void {
    event.preventDefault();
    if (this.busy() || !this.canConfirm()) return;
    this.confirmed.emit(this.model().reason.trim());
  }
}
