import { ChangeDetectionStrategy, Component, output, signal } from '@angular/core';
import { Button } from '../../../shared/ui/button/button';

const MAX_DIGITS = 4;
const DIGITS = ['1', '2', '3', '4', '5', '6', '7', '8', '9'] as const;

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
  template: `
    <!-- Painel no canto, SEM cortina de tela cheia: os cartões continuam tocáveis enquanto se digita. -->
    <div class="fixed right-2 bottom-52 z-40 w-[min(20rem,calc(100%-1rem))] md:bottom-28" role="group" aria-label="Piloto fora da lista">
      <div class="grid gap-2 rounded-xl border-2 border-line-strong bg-canvas p-3 shadow-xl">
        <h2 class="text-xl font-bold">Piloto fora da lista</h2>
                <output class="block rounded-lg border-2 border-line-strong bg-surface p-3 text-center text-6xl leading-none font-bold" aria-live="polite">#{{ typed() }}</output>
        <div class="grid grid-cols-3 gap-3">
          @for (d of digits; track d) {
            <button uiButton type="button" size="track" variant="secondary" class="text-3xl" (click)="press(d)">{{ d }}</button>
          }
          <button uiButton type="button" size="track" variant="secondary" [disabled]="!typed()" (click)="erase()">Apagar</button>
          <button uiButton type="button" size="track" variant="secondary" class="text-3xl" (click)="press('0')">0</button>
          <button uiButton type="button" size="track" variant="secondary" (click)="cancelled.emit()">Cancelar</button>
        </div>
        <button uiButton type="button" size="track" variant="primary" [disabled]="!typed()" (click)="confirmed.emit(typed())">
          Registrar passagem
        </button>
      </div>
    </div>
  `,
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
