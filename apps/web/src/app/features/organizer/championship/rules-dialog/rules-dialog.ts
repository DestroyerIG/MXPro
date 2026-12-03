import { ChangeDetectionStrategy, Component, type ElementRef, inject, input, output, signal, viewChild } from '@angular/core';
import { FormField as SignalFormField, form, max, min, submit } from '@angular/forms/signals';
import { CHAMPIONSHIP_TIEBREAKS, CHAMPIONSHIP_TIEBREAK_LABELS, type ChampionshipDto, type ChampionshipTiebreak } from '@mxpro/shared';
import { toApiProblem } from '../../../../core/http/api-problem';
import { Button } from '../../../../shared/ui/button/button';
import { Control, FormField } from '../../../../shared/ui/form-field/form-field';
import { ToastService } from '../../../../shared/ui/toast/toast.service';
import { ChampionshipApi } from '../championship-api';

/**
 * Editar as regras do campeonato (descarte e desempate). O diálogo faz o PATCH e, se der certo, fecha e
 * emite `saved`; quem usa só recarrega o ranking. Num erro (ex.: 422), a mensagem da API fica dentro do
 * diálogo e o que foi digitado continua ali para corrigir.
 * `<dialog>` nativo: o navegador cuida de foco, Esc e do fundo escurecido, sem biblioteca.
 */
@Component({
  selector: 'app-championship-rules-dialog',
  imports: [SignalFormField, FormField, Control, Button],
  template: `
    <dialog
      #dialog
      aria-labelledby="championship-rules-heading"
      class="m-auto w-[min(30rem,calc(100vw-2rem))] rounded-lg border border-line bg-surface p-0 text-ink backdrop:bg-black/50"
    >
      <form novalidate class="grid gap-4 p-5" (submit)="onSubmit($event)">
        <h2 id="championship-rules-heading" class="text-lg font-bold">Regras de {{ championship().name }} {{ championship().season }}</h2>
        <ui-form-field label="Etapas descartadas" required hint="De 0 a 20. Descartam-se as de menor pontuação, mas sempre sobra uma etapa." [error]="discardError()">
          <input uiControl type="number" [formField]="rulesForm.discardCount" />
        </ui-form-field>
        <ui-form-field label="Desempate" required>
          <select uiControl [formField]="rulesForm.tiebreak">
            @for (o of tiebreakOptions; track o.id) {
              <option [value]="o.id">{{ o.label }}</option>
            }
          </select>
        </ui-form-field>
        @if (error(); as message) {
          <p role="alert" class="rounded-md border-2 border-danger bg-surface px-3 py-2 text-sm font-bold text-danger-text">{{ message }}</p>
        }
        <div class="flex flex-wrap justify-end gap-2">
          <button uiButton type="button" variant="secondary" (click)="close()">Cancelar</button>
          <button uiButton type="submit" [disabled]="busy()">Salvar regras</button>
        </div>
      </form>
    </dialog>
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class RulesDialog {
  private readonly api = inject(ChampionshipApi);
  private readonly toasts = inject(ToastService);

  readonly championship = input.required<ChampionshipDto>();
  readonly saved = output<void>();

  protected readonly tiebreakOptions = CHAMPIONSHIP_TIEBREAKS.map((id) => ({ id, label: CHAMPIONSHIP_TIEBREAK_LABELS[id] }));
  protected readonly busy = signal(false);
  protected readonly error = signal<string | null>(null);
  private readonly dialog = viewChild.required<ElementRef<HTMLDialogElement>>('dialog');

  // Signal Forms: o modelo é um signal comum; `form()` cria o estado dos campos e as validações.
  private readonly model = signal<{ discardCount: number; tiebreak: ChampionshipTiebreak }>({ discardCount: 0, tiebreak: 'COUNTBACK' });
  protected readonly rulesForm = form(this.model, (p) => {
    min(p.discardCount, 0, { message: 'Use de 0 a 20.' });
    max(p.discardCount, 20, { message: 'Use de 0 a 20.' });
  });
  protected discardError(): string | null {
    const state = this.rulesForm.discardCount();
    const value = this.model().discardCount;
    if (!Number.isInteger(value)) return 'Informe um número inteiro.';
    return state.errors()[0]?.message ?? null;
  }

  /** Abre com as regras em vigor. */
  open(): void {
    const { discardCount, tiebreak } = this.championship();
    this.model.set({ discardCount, tiebreak });
    this.error.set(null);
    this.dialog().nativeElement.showModal();
  }

  close(): void {
    this.dialog().nativeElement.close();
  }

  protected onSubmit(event: Event): void {
    event.preventDefault();
    // O signal muda na hora; o botão só fica desabilitado no próximo ciclo. Este teste segura o 2º clique.
    if (this.busy() || this.discardError()) return;
    this.busy.set(true);
    this.error.set(null);
    void submit(this.rulesForm, async () => {
      try {
        await this.api.updateRules(this.championship().id, this.model());
        this.close();
        this.toasts.show('Regras do campeonato salvas.', { tone: 'ok' });
        this.saved.emit();
      } catch (err) {
        this.error.set(toApiProblem(err).message);
      } finally {
        this.busy.set(false);
      }
      return undefined;
    });
  }
}
