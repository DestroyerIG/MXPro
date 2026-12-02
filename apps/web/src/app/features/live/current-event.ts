import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { type CanActivateFn, Router } from '@angular/router';
import { BrandLogo } from '../../shared/brand-logo/brand-logo';
import { LiveApi } from './live-api';

/**
 * Guard de `/ao-vivo` e `/ao-vivo/telao` (sem evento na URL): pergunta à API o evento publicado mais
 * próximo de hoje e devolve um `UrlTree`, que faz o router REDIRECIONAR para `/ao-vivo/<id>` (+ sufixo).
 * Sem evento (ou sem resposta), devolve `true`: a rota abre e mostra o aviso `NoLiveEvent`.
 * Alternativa: `redirectTo` com função, mas ela não tem como "ficar" na rota para mostrar o aviso.
 */
export function redirectToCurrentEvent(...suffix: string[]): CanActivateFn {
  return async () => {
    const router = inject(Router);
    try {
      const eventId = await inject(LiveApi).current();
      return eventId ? router.createUrlTree(['/ao-vivo', eventId, ...suffix]) : true;
    } catch {
      return true;
    }
  };
}

/** Aviso quando não há nenhum evento publicado para acompanhar. */
@Component({
  selector: 'app-no-live-event',
  imports: [BrandLogo],
  template: `
    <div class="grid min-h-dvh place-items-center bg-canvas px-4 text-center text-ink">
      <div class="grid justify-items-center gap-4">
        <app-brand-logo />
        <p class="text-lg font-bold">Nenhuma prova ao vivo agora</p>
      </div>
    </div>
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class NoLiveEvent {}
