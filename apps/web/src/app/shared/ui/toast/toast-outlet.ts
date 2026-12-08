import { ChangeDetectionStrategy, Component, computed, inject } from '@angular/core';
import { ToastCard } from './toast-card';
import { ToastService } from './toast.service';

/**
 * Onde os toasts aparecem. Fica uma única vez no componente raiz (App).
 * A região `aria-live` existe sempre na página, para leitores de tela anunciarem cada toast novo.
 * Quando uma tela desenha os toasts dentro dela (pista: faixa de avisos), este outlet fica vazio, para
 * nada flutuar por cima dos cartões e o leitor de tela não anunciar o mesmo aviso duas vezes.
 */
@Component({
  selector: 'ui-toast-outlet',
  imports: [ToastCard],
  template: `
    <div role="status" aria-live="polite" class="pointer-events-none fixed right-0 bottom-0 left-0 z-50 flex flex-col items-center gap-2 p-4">
      @for (toast of toasts(); track toast.id) {
        <ui-toast-card [toast]="toast" />
      }
    </div>
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ToastOutlet {
  private readonly service = inject(ToastService);
  protected readonly toasts = computed(() => (this.service.hostedLocally() ? [] : this.service.toasts()));
}
