import { ChangeDetectionStrategy, Component, output, signal } from '@angular/core';
import { Button } from '../../../shared/ui/button/button';

const MAX_DIGITS = 4;
const DIGITS = ['1', '2', '3', '4', '5', '6', '7', '8', '9'] as const; // o 0 vem logo depois, na 2ª linha

/**
 * Teclado numérico grande para o piloto "fora da lista" (passou, mas não está no pacote da bateria).
 * Botões enormes: uso com luva, sol forte. Não decide nada: só devolve o número digitado; quem grava
 * (e vincula ao piloto, se o número existir) é a `TimingSession`.
 *
 * Conceito: `output()` avisa o pai, como no PilotCard. Aqui são dois: `confirmed` (leva o número) e `cancelled`.
 */
@Component({
  selector: 'app-off-list-keypad',
  imports: [Button],
  // Painel DOCADO no fluxo da tela (entre os cartões e a barra de ações), não flutuante: enquanto está
  // aberto a área dos cartões encolhe e rola, então nada fica coberto. Digitar não trava os cartões.
  template: `
    <div class="grid gap-2 border-t-2 border-line-strong bg-canvas p-2 sm:px-6" role="group" aria-label="Piloto fora da lista">
      <div class="flex items-center justify-between gap-3">
        <h2 class="text-base font-bold">Piloto fora da lista</h2>
        <output class="block min-w-32 rounded-lg border-2 border-line-strong bg-surface px-3 py-1 text-center text-3xl leading-none font-bold" aria-live="polite">#{{ typed() }}</output>
      </div>
      <div class="grid grid-cols-5 gap-2">
        @for (d of digits; track d) {
          <button uiButton type="button" size="lg" variant="secondary" class="text-2xl" (click)="press(d)">{{ d }}</button>
        }
        <button uiButton type="button" size="lg" variant="secondary" class="text-2xl" (click)="press('0')">0</button>
      </div>
      <div class="grid grid-cols-3 gap-2">
        <button uiButton type="button" size="lg" variant="secondary" [disabled]="!typed()" (click)="erase()">Apagar</button>
        <button uiButton type="button" size="lg" variant="secondary" (click)="cancelled.emit()">Cancelar</button>
        <button uiButton type="button" size="lg" variant="primary" [disabled]="!typed()" (click)="confirmed.emit(typed())">Registrar passagem</button>
      </div>
    </div>
  `,
  host: { class: 'block shrink-0' },
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class OffListKeypad {
  protected readonly digits = DIGITS;
  protected readonly typed = signal('');

  readonly confirmed = output<string>();
  readonly cancelled = output<void>();

  protected press(digit: string): void {
    this.typed.update((t) => (t.length < MAX_DIGITS ? t + digit : t));
  }

  protected erase(): void {
    this.typed.update((t) => t.slice(0, -1));
  }
}
