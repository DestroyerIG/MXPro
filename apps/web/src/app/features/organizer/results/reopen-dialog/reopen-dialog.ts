import { ChangeDetectionStrategy, Component, computed, inject, input, output, signal, viewChild } from '@angular/core';
import { apiErrorCode, toApiProblem } from '../../../../core/http/api-problem';
import { ToastService } from '../../../../shared/ui/toast/toast.service';
import { ReasonDialog } from '../reason-dialog/reason-dialog';
import { ResultsApi } from '../results-api';

/**
 * Reabrir a revisão oficial vigente de uma categoria no dia, com motivo de 10 a 500 caracteres.
 * Usado na lista (/painel/resultados) e na revisão. O próprio diálogo faz a chamada, para as duas
 * telas se comportarem igual; quem usa só recarrega os dados no `changed` (reaberta agora, ou já não
 * estava oficial: `NOT_OFFICIAL`, por exemplo reaberta em outra aba).
 */
@Component({
  selector: 'app-reopen-dialog',
  imports: [ReasonDialog],
  template: `
    <app-reason-dialog
      [heading]="'Reabrir ' + categoryName() + '?'"
      confirmLabel="Reabrir"
      tone="danger"
      [minLength]="10"
      [maxLength]="500"
      hint="Fica no histórico de revisões, com seu nome e a data."
      [busy]="busy()"
      (confirmed)="reopen($event)"
    >
      <p class="text-sm text-ink-2">
        {{ revisionLabel() }} deixa de valer, o resultado volta a "Provisório" e as correções ficam liberadas. Para
        valer de novo, oficialize outra vez.
      </p>
    </app-reason-dialog>
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ReopenDialog {
  private readonly api = inject(ResultsApi);
  private readonly toasts = inject(ToastService);

  readonly eventId = input.required<string>();
  readonly categoryName = input.required<string>();
  /** A revisão vigente (a que será reaberta). O nº é opcional: a grade do enduro só conhece o id do oficial. */
  readonly revision = input<{ id: string; revision?: number } | null>(null);
  protected readonly revisionLabel = computed(() => {
    const n = this.revision()?.revision;
    return n === undefined ? 'A revisão vigente' : `A revisão ${n}`;
  });
  readonly changed = output<void>();

  protected readonly busy = signal(false);
  private readonly dialog = viewChild.required(ReasonDialog);

  open(): void {
    this.dialog().open();
  }

  protected async reopen(reason: string): Promise<void> {
    const revision = this.revision();
    // O signal muda na hora; o botão só fica desabilitado no próximo ciclo de tela. Este teste segura o 2º clique.
    if (!revision || this.busy()) return;
    this.busy.set(true);
    try {
      await this.api.reopen(this.eventId(), revision.id, reason);
      this.dialog().close();
      this.toasts.show(`${revision.revision === undefined ? 'Resultado' : `Revisão ${revision.revision}`} de ${this.categoryName()} reaberta.`, { tone: 'ok' });
      this.changed.emit();
    } catch (err) {
      this.toasts.show(toApiProblem(err).message, { tone: 'danger' });
      if (apiErrorCode(err) === 'NOT_OFFICIAL') {
        this.dialog().close();
        this.changed.emit();
      }
    } finally {
      this.busy.set(false);
    }
  }
}
