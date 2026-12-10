import { ChangeDetectionStrategy, Component } from '@angular/core';
import { RouterLink, RouterLinkActive, RouterOutlet } from '@angular/router';
import { PilotFrame } from '../../registration/pilot-frame/pilot-frame';

const TABS = [
  { path: '/piloto', label: 'Resumo', exact: true },
  { path: '/piloto/campeonatos', label: 'Campeonatos', exact: false },
  { path: '/piloto/historico', label: 'Histórico', exact: false },
  { path: '/piloto/inscricoes', label: 'Minhas inscrições', exact: false },
  { path: '/piloto/perfil', label: 'Meu perfil', exact: false },
];

/**
 * Moldura da área do piloto: título + abas. As abas são LINKS de rota (cada uma tem URL própria, funciona
 * o botão voltar e dá para compartilhar), não o `ui-tabs`, que só troca um valor na tela.
 * `routerLinkActive` + `ariaCurrentWhenActive` marcam `aria-current="page"` na aba aberta, e o destaque vem
 * das variantes `aria-[current=page]:` (como no menu do painel): classes trocadas pelo `routerLinkActive`
 * disputariam com `bg-surface`/`text-ink` pela ordem do CSS. `<router-outlet>` mostra a rota-filha.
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
            routerLinkActive="is-active"
            [routerLinkActiveOptions]="{ exact: t.exact }"
            ariaCurrentWhenActive="page"
            class="inline-flex h-9 items-center rounded-full border border-line-strong bg-surface px-4 text-sm font-bold text-ink hover:bg-zebra
                   aria-[current=page]:border-brand-strong aria-[current=page]:bg-brand-strong aria-[current=page]:text-on-brand"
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
