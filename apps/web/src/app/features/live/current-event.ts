import { ChangeDetectionStrategy, Component, DestroyRef, Injectable, effect, inject, input, signal } from '@angular/core';
import { type CanActivateFn, Router } from '@angular/router';
import { BrandLogo } from '../../shared/brand-logo/brand-logo';
import { LiveApi } from './live-api';

/** Sem resposta do `/current`: a tela de aviso pergunta de novo depois deste tempo. */
export const CURRENT_RETRY_MS = 5_000;

/**
 * O guard só devolve `true` ou um `UrlTree`; não tem como entregar dados à tela. Este service de root guarda
 * se a última consulta falhou, para a tela de aviso dizer "não conectou" em vez de "não há prova".
 */
@Injectable({ providedIn: 'root' })
export class CurrentEventLookup {
  failed = false;
}

/**
 * Guard de `/ao-vivo` e `/ao-vivo/telao` (sem evento na URL): pergunta à API o evento publicado mais
 * próximo de hoje e devolve um `UrlTree`, que faz o router REDIRECIONAR para `/ao-vivo/<id>` (+ sufixo).
 * Sem evento (ou sem resposta), devolve `true`: a rota abre e mostra o aviso `NoLiveEvent`.
 * Alternativa: `redirectTo` com função, mas ela não tem como "ficar" na rota para mostrar o aviso.
 */
export function redirectToCurrentEvent(...suffix: string[]): CanActivateFn {
  return async (route) => {
    const router = inject(Router);
    const lookup = inject(CurrentEventLookup);
    try {
      const eventId = await inject(LiveApi).current();
      lookup.failed = false;
      // Mantém o `?categoria=` (vindo do link curto /telao/<categoria>).
      return eventId ? router.createUrlTree(['/ao-vivo', eventId, ...suffix], { queryParams: route.queryParams }) : true;
    } catch {
      lookup.failed = true;
      return true;
    }
  };
}

/**
 * Aviso quando não há nenhum evento publicado para acompanhar, ou quando o `/current` não respondeu.
 * No segundo caso, pergunta de novo a cada 5 s e, quando achar o evento, leva até ele.
 */
@Component({
  selector: 'app-no-live-event',
  imports: [BrandLogo],
  template: `
    <div class="grid min-h-dvh place-items-center bg-canvas px-4 text-center text-ink">
      <div class="grid justify-items-center gap-4">
        <app-brand-logo />
        @if (failed()) {
          <p role="alert" class="text-lg font-bold">Não foi possível conectar. Tentando de novo…</p>
        } @else {
          <p class="text-lg font-bold">Nenhuma prova ao vivo agora</p>
        }
      </div>
    </div>
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class NoLiveEvent {
  /** Sufixo depois do evento (ex.: `['telao']`), vindo do `data` da rota pelo `withComponentInputBinding`. */
  readonly suffix = input<readonly string[]>([]);

  private readonly api = inject(LiveApi);
  private readonly router = inject(Router);
  protected readonly failed = signal(inject(CurrentEventLookup).failed);
  /** Sobe a cada tentativa que falha: faz o effect agendar a próxima. */
  private readonly attempts = signal(0);
  private destroyed = false;

  constructor() {
    // effect com onCleanup: agenda a próxima tentativa; se a tela sair antes, o timer é cancelado.
    effect((onCleanup) => {
      this.attempts();
      if (!this.failed()) return;
      const timer = setTimeout(() => void this.retry(), CURRENT_RETRY_MS);
      onCleanup(() => clearTimeout(timer));
    });
    inject(DestroyRef).onDestroy(() => (this.destroyed = true));
  }

  private async retry(): Promise<void> {
    try {
      const eventId = await this.api.current();
      if (this.destroyed) return;
      if (eventId) await this.router.navigate(['/ao-vivo', eventId, ...this.suffix()], { queryParamsHandling: 'preserve' });
      else this.failed.set(false);
    } catch {
      this.attempts.update((n) => n + 1);
    }
  }
}
