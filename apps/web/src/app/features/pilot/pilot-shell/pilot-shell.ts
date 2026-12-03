import { ChangeDetectionStrategy, Component } from '@angular/core';
import { RouterLink, RouterLinkActive, RouterOutlet } from '@angular/router';
import { PilotFrame } from '../../registration/pilot-frame/pilot-frame';

const TABS = [
  { path: '/piloto', label: 'Resumo', exact: true },
  { path: '/piloto/campeonatos', label: 'Campeonatos', exact: false },
  { path: '/piloto/historico', label: 'Histórico', exact: false },
  { path: '/piloto/inscricoes', label: 'Minhas inscrições', exact: false },
];

/**
 * Moldura da área do piloto: título + abas. As abas são LINKS de rota (cada uma tem URL própria, funciona
 * o botão voltar e dá para compartilhar), não o `ui-tabs`, que só troca um valor na tela.
 * `routerLinkActive` põe a classe na aba cuja rota está aberta; `<router-outlet>` mostra a rota-filha.
 */
@Component({
  selector: 'app-pilot-shell',
  imports: [PilotFrame, RouterLink, RouterLinkActive, RouterOutlet],
  template: `
    <app-pilot-frame heading="Minha área">
      <nav aria-label="Seções da área do piloto" class="-mx-1 mb-4 flex flex-wrap gap-2 px-1">
        @for (t of tabs; track t.path) {
          <a
            [routerLink]="t.path"
            routerLinkActive="bg-brand-strong border-brand-strong text-on-brand"
            [routerLinkActiveOptions]="{ exact: t.exact }"
            ariaCurrentWhenActive="page"
            class="inline-flex h-9 items-center rounded-full border border-line-strong bg-surface px-4 text-sm font-bold text-ink hover:bg-zebra"
          >
            {{ t.label }}
          </a>
        }
      </nav>
      <router-outlet />
    </app-pilot-frame>
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class PilotShell {
  protected readonly tabs = TABS;
}
