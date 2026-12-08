import { ChangeDetectionStrategy, Component, booleanAttribute, computed, inject, input } from '@angular/core';
import { ToastService, type Toast, type ToastTone } from './toast.service';

const TONE_BORDER: Record<ToastTone, string> = {
  info: 'border-l-brand',
  ok: 'border-l-ok',
  warn: 'border-l-warn',
  danger: 'border-l-danger',
};

/**
 * Um toast: mensagem, ação (ex.: Desfazer) e fechar. Usado pelo outlet global (flutuante) e pela faixa de
 * avisos da pista (`inline`: sem sombra e sem folga vertical, para caber na faixa de altura fixa).
 */
@Component({
  selector: 'ui-toast-card',
  template: `
    <span class="min-w-0 flex-1 text-sm">{{ toast().message }}</span>
    @if (toast().action; as action) {
      <button
        type="button"
        class="h-10 shrink-0 cursor-pointer rounded-md bg-brand-strong px-4 text-sm font-bold text-on-brand"
        (click)="act()"
      >
        {{ action.label }}
      </button>
    }
    <button
      type="button"
      class="grid size-10 shrink-0 cursor-pointer place-items-center rounded-md text-on-chrome-muted hover:bg-chrome-hover"
      aria-label="Fechar aviso"
      (click)="close()"
    >
      ✕
    </button>
  `,
  // host: classes no próprio <ui-toast-card>, sem um <div> a mais em volta.
  host: { '[class]': 'classes()', '[attr.data-toast]': 'toast().id' },
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ToastCard {
  private readonly service = inject(ToastService);
  readonly toast = input.required<Toast>();
  /**
   * Dentro de uma tela (faixa de avisos da pista), e não flutuando por cima dela.
   * `booleanAttribute`: permite escrever só `<ui-toast-card inline />` (sem `[inline]="true"`).
   */
  readonly inline = input(false, { transform: booleanAttribute });
  /**
   * Pergunta, na hora do toque, se a ação/fechar pode valer. A pista usa para ignorar o toque logo depois de a
   * faixa de avisos mudar (o botão acabou de chegar embaixo do dedo). Padrão: sempre pode.
   */
  readonly canAct = input<() => boolean>(() => true);
  protected act(): void {
    if (this.canAct()()) this.service.runAction(this.toast().id);
  }

  protected close(): void {
    if (this.canAct()()) this.service.dismiss(this.toast().id);
  }

  protected readonly classes = computed(
    () =>
      'flex max-w-full items-center gap-3 rounded-lg border-l-4 bg-chrome pr-2 pl-4 text-on-chrome ' +
      (this.inline() ? '' : 'pointer-events-auto py-2 shadow-float ') +
      TONE_BORDER[this.toast().tone],
  );
}
