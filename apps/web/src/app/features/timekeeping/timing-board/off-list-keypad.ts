import { ChangeDetectionStrategy, Component, ElementRef, afterNextRender, output, signal, viewChildren } from '@angular/core';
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
  // Painel DOCADO no fluxo da tela (fora da área que rola), não flutuante: enquanto está aberto a área
  // dos cartões encolhe e rola, então nada fica coberto. Digitar não trava os cartões.
  // De pé fica embaixo dos cartões; deitado (`landscape:`) vira coluna à direita, porque ali falta altura,
  // não largura. Compacto: 4 linhas de botões de 48px (alvo para luva), sem título grande.
  template: `
    <div class="grid content-start gap-2 p-2 sm:px-4" role="group" aria-label="Piloto fora da lista">
      <div class="flex items-center gap-2">
        <h2 class="text-sm leading-tight font-bold">Fora da lista</h2>
        <output class="flex h-12 min-w-0 flex-1 items-center justify-center rounded-lg border-2 border-line-strong bg-surface px-2 text-3xl leading-none font-bold" aria-live="polite">#{{ typed() }}</output>
        <button uiButton type="button" size="lg" variant="secondary" class="shrink-0" (click)="cancelled.emit()">Cancelar</button>
      </div>
      <div class="grid grid-cols-5 gap-2">
        @for (d of digits; track d) {
          <button #digit uiButton type="button" size="lg" variant="secondary" class="text-2xl" (click)="press(d)">{{ d }}</button>
        }
        <button uiButton type="button" size="lg" variant="secondary" class="text-2xl" (click)="press('0')">0</button>
      </div>
      <div class="grid grid-cols-[auto_minmax(0,1fr)] gap-2">
        <button uiButton type="button" size="lg" variant="secondary" [disabled]="!typed()" (click)="erase()">Apagar</button>
        <button uiButton type="button" size="lg" variant="primary" [disabled]="!typed()" (click)="confirmed.emit(typed())">Registrar passagem</button>
      </div>
    </div>
  `,
  host: {
    class:
      'block shrink-0 border-line-strong bg-canvas portrait:border-t-2 ' +
      'landscape:w-80 landscape:overflow-y-auto landscape:border-l-2',
  },
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class OffListKeypad {
  protected readonly digits = DIGITS;
  protected readonly typed = signal('');

  readonly confirmed = output<string>();
  readonly cancelled = output<void>();

  private readonly digitButtons = viewChildren('digit', { read: ElementRef<HTMLButtonElement> });

  constructor() {
    // Ao abrir, o foco vai para o 1º dígito: quem usa teclado ou leitor de tela já começa a digitar aqui.
    // Sem "focus trap": o teclado é docado (não modal) e os cartões continuam tocáveis.
    afterNextRender(() => this.digitButtons()[0]?.nativeElement.focus());
  }

  protected press(digit: string): void {
    this.typed.update((t) => (t.length < MAX_DIGITS ? t + digit : t));
  }

  protected erase(): void {
    this.typed.update((t) => t.slice(0, -1));
  }
}
