import { ChangeDetectionStrategy, Component, type ElementRef, computed, inject, input, output, signal, viewChild } from '@angular/core';
import { type EventDeletionSummaryDto, deleteConfirmationMatches } from '@mxpro/shared';
import { toApiProblem } from '../../../../core/http/api-problem';
import { plural } from '../../../../shared/format/plural';
import { Button } from '../../../../shared/ui/button/button';
import { EventsApi } from '../events-api';

let nextId = 0;

/**
 * Diálogo de exclusão de evento (ADR 0011). Não reaproveita o `ui-confirm-dialog` porque este precisa
 * de coisas que ele não tem: carregar a prévia ao abrir, desabilitar o botão até o nome bater, e
 * continuar aberto mostrando o erro quando a API recusa (o genérico fecha antes de confirmar).
 *
 * Mesmo <dialog> nativo com showModal(): foco preso, Esc fecha, fundo inerte.
 * `input()`/`output()` são a API de entrada/saída de componentes baseada em signals.
 */
@Component({
  selector: 'app-delete-event-dialog',
  imports: [Button],
  template: `
    <dialog
      #dialog
      [attr.aria-labelledby]="headingId"
      class="m-auto w-[min(36rem,calc(100vw-2rem))] rounded-lg border border-line bg-surface p-0 text-ink backdrop:bg-black/50"
      (cancel)="onCancel($event)"
    >
      <form method="dialog" class="grid gap-4 p-5" (submit)="confirm($event)">
        <h2 [id]="headingId" class="text-lg font-bold">Excluir este evento?</h2>
        <!-- role="status" (aria-live polite): o leitor de tela anuncia "Carregando…" e, depois, o resumo que o substitui.
             O container fica sempre no DOM; região live criada junto com o conteúdo costuma não ser anunciada. -->
        <div class="grid gap-3 text-sm text-ink-2" role="status" aria-live="polite">
          @if (summary(); as s) {
            <p>
              Isto apaga o evento <strong class="text-ink">{{ s.eventName }}</strong> e tudo o que ele tem. Não dá para desfazer.
            </p>
            @if (items().length > 0) {
              <ul class="list-disc pl-5" aria-label="O que será apagado">
                @for (item of items(); track item) {
                  <li>{{ item }}</li>
                }
              </ul>
            }
            @if (s.paidPayments > 0 || s.pendingPayments > 0) {
              <p class="rounded-md border border-line-strong px-3 py-2">
                Pagamentos já recebidos não são estornados automaticamente; faça o estorno no Mercado Pago se precisar.
              </p>
            }
            @if (s.championshipName && s.officialResults > 0) {
              <p class="rounded-md border border-line-strong px-3 py-2">O ranking do campeonato {{ s.championshipName }} vai mudar.</p>
            }
            <label class="block text-xs font-bold text-ink-2" [for]="inputId">Digite o nome do evento para confirmar</label>
            <input
              [id]="inputId"
              type="text"
              autocomplete="off"
              class="h-10 w-full rounded-md border border-control bg-surface px-3 text-sm text-ink"
              [value]="typed()"
              (input)="typed.set($any($event.target).value)"
            />
          } @else if (loadError()) {
            <p role="alert" class="font-bold text-danger-text">{{ loadError() }}</p>
          } @else {
            <p aria-busy="true">Carregando o que será apagado…</p>
          }
          @if (error(); as message) {
            <p role="alert" class="rounded-md border-2 border-danger bg-surface px-4 py-3 font-bold text-danger-text">{{ message }}</p>
          }
        </div>
        <div class="flex flex-wrap justify-end gap-2">
          <button uiButton type="button" variant="secondary" autofocus [disabled]="busy()" (click)="close()">Voltar</button>
          <button uiButton type="submit" variant="danger" [disabled]="!canConfirm()">
            {{ busy() ? 'Excluindo…' : 'Excluir evento' }}
          </button>
        </div>
      </form>
    </dialog>
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class DeleteEventDialog {
  private readonly api = inject(EventsApi);
  readonly eventId = input.required<string>();
  /** Disparado depois que a API confirmou a exclusão (a tela decide para onde ir). */
  readonly deleted = output<void>();

  protected readonly headingId = `delete-event-${nextId}`;
  protected readonly inputId = `delete-event-name-${nextId++}`;
  private readonly dialog = viewChild.required<ElementRef<HTMLDialogElement>>('dialog');

  protected readonly summary = signal<EventDeletionSummaryDto | null>(null);
  protected readonly loadError = signal<string | null>(null);
  protected readonly error = signal<string | null>(null);
  protected readonly typed = signal('');
  protected readonly busy = signal(false);

  /** computed: o botão só habilita quando o texto bate com o nome (mesma regra que a API aplica). */
  protected readonly canConfirm = computed(() => {
    const s = this.summary();
    return !!s && !this.busy() && deleteConfirmationMatches(s.eventName, this.typed());
  });

  /** Só o que existe (contagem zero não aparece). */
  protected readonly items = computed(() => {
    const s = this.summary();
    if (!s) return [];
    const n = (value: number) => value.toLocaleString('pt-BR');
    const list: string[] = [];
    if (s.categories > 0) list.push(`${n(s.categories)} ${s.categories === 1 ? 'categoria' : 'categorias'}`);
    if (s.heats > 0) list.push(`${n(s.heats)} ${s.heats === 1 ? 'bateria' : 'baterias'}`);
    if (s.registrations > 0) list.push(`${n(s.registrations)} ${s.registrations === 1 ? 'inscrição' : 'inscrições'}`);
    if (s.payments > 0) {
      const pending = s.pendingPayments > 0 ? ` (${plural(s.pendingPayments, 'pendente', 'pendentes')})` : '';
      list.push(`${n(s.payments)} ${s.payments === 1 ? 'pagamento Pix' : 'pagamentos Pix'}${pending}`);
    }
    if (s.timingEvents > 0) list.push(`${n(s.timingEvents)} ${s.timingEvents === 1 ? 'tempo de cronometragem' : 'tempos de cronometragem'}`);
    if (s.enduroTimes > 0) list.push(`${n(s.enduroTimes)} ${s.enduroTimes === 1 ? 'tempo de enduro' : 'tempos de enduro'}`);
    if (s.officialResults > 0) list.push(`${n(s.officialResults)} ${s.officialResults === 1 ? 'resultado oficial' : 'resultados oficiais'}`);
    return list;
  });

  /** Número da busca de resumo em andamento: respostas de aberturas anteriores são ignoradas. */
  private loadToken = 0;

  /** Esc durante a exclusão: bloqueado, senão uma falha da API passaria sem ninguém ver. */
  protected onCancel(event: Event): void {
    if (this.busy()) event.preventDefault();
  }

  /** Abre o diálogo e busca a prévia na API (sempre a mais recente: o evento pode ter mudado). */
  async open(): Promise<void> {
    this.summary.set(null);
    this.loadError.set(null);
    this.error.set(null);
    this.typed.set('');
    this.dialog().nativeElement.showModal();
    const token = ++this.loadToken;
    try {
      const result = await this.api.deletionSummary(this.eventId());
      if (token === this.loadToken) this.summary.set(result);
    } catch (err) {
      if (token === this.loadToken) this.loadError.set(toApiProblem(err).message);
    }
  }

  close(): void {
    if (this.busy()) return;
    this.dialog().nativeElement.close();
  }

  protected async confirm(event: Event): Promise<void> {
    // O <form method="dialog"> fecharia o diálogo sozinho; aqui só fecha se a API aceitar.
    event.preventDefault();
    if (!this.canConfirm()) return;
    this.busy.set(true);
    this.error.set(null);
    try {
      await this.api.remove(this.eventId(), this.typed().trim());
      this.busy.set(false); // close() não fecha enquanto ocupado
      this.close();
      this.deleted.emit();
    } catch (err) {
      this.error.set(toApiProblem(err).message);
    } finally {
      this.busy.set(false);
    }
  }
}
