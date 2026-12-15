import { ChangeDetectionStrategy, Component, DestroyRef, ElementRef, afterNextRender, computed, inject, input, signal, viewChild } from '@angular/core';
import type { LiveSponsorDto } from '@mxpro/shared';

/** Velocidade da rolagem, em alturas de tela por segundo (a mesma do telao.js: 1rem = 10% da altura). */
const SCREEN_HEIGHTS_PER_S = 0.1;

/**
 * Letreiro dos patrocinadores: logos grandes passando sem parar, da direita para a esquerda.
 * A lista é desenhada em duas metades iguais e a animação anda exatamente uma metade; quando ela recomeça, a
 * segunda metade está no lugar da primeira e a emenda não aparece. Mesmo comportamento do `public/telao.js`.
 */
@Component({
  selector: 'app-sponsor-marquee',
  template: `
    <!-- "!important": vence a regra geral de "reduzir animações" (styles.css). Parado, parte dos logos nunca apareceria. -->
    <div class="track" [style.animation-duration]="duration() + 's !important'">
      @for (copy of copies(); track copy; let first = $first) {
        <!-- As cópias são só visuais: leitor de tela lê cada patrocinador uma vez. -->
        <div #group class="group" [attr.aria-hidden]="first ? null : 'true'">
          @for (s of sponsors(); track $index) {
            @if (failedLogos().has(s.logoUrl)) {
              <span class="name">{{ s.name }}</span>
            } @else {
              <!-- (error): a imagem não carregou (fora do ar, formato desconhecido); no lugar, o nome. -->
              <img [src]="s.logoUrl" [alt]="first ? s.name : ''" (error)="logoFailed(s)" />
            }
          }
        </div>
      }
    </div>
  `,
  styles: `
    :host { display: block; position: relative; height: 100%; overflow: hidden; border-radius: 1vh; background: var(--color-live-surface); }
    .track { display: flex; width: max-content; height: 100%; animation: sponsor-roll 60s linear infinite; }
    .group { display: flex; flex: none; align-items: center; }
    /* Altura fixa: logo pequeno é ampliado. Largura máxima de 4 alturas, sem deformar. */
    img { flex: none; width: auto; height: 13.5vh; max-width: 54vh; margin: 0 3.5vh; object-fit: contain; }
    .name { flex: none; margin: 0 3.5vh; font-size: 5vh; font-weight: bold; white-space: nowrap; }
    @keyframes sponsor-roll { to { transform: translate3d(-50%, 0, 0); } }
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class SponsorMarquee {
  readonly sponsors = input.required<readonly LiveSponsorDto[]>();

  /** Medidas em px: largura de uma passada por todos os logos, largura da faixa e altura da tela. */
  private readonly size = signal({ group: 0, box: 0, screen: 1 });
  /** Quantas vezes a lista se repete em cada metade para cobrir a faixa inteira. */
  private readonly perHalf = computed(() => {
    const { group, box } = this.size();
    return group > 0 ? Math.max(1, Math.ceil(box / group)) : 1;
  });
  protected readonly copies = computed(() => Array.from({ length: this.perHalf() * 2 }, (_, i) => i));
  /** Proporcional à largura: com 2 ou com 20 patrocinadores, a velocidade é a mesma. */
  protected readonly duration = computed(() => {
    const { group, screen } = this.size();
    return Math.max(1, (this.perHalf() * group) / (screen * SCREEN_HEIGHTS_PER_S));
  });
  protected readonly failedLogos = signal<ReadonlySet<string>>(new Set());

  private readonly group = viewChild.required<ElementRef<HTMLElement>>('group');

  constructor() {
    const host = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
    const destroyRef = inject(DestroyRef);
    // afterNextRender: medir só depois de desenhado. O ResizeObserver avisa quando um logo carrega (a lista
    // alarga) e quando a janela muda; sem ele, seria preciso ouvir cada imagem e o resize da janela.
    afterNextRender(() => {
      if (typeof ResizeObserver === 'undefined') return;
      const group = this.group().nativeElement;
      const observer = new ResizeObserver(() =>
        this.size.set({ group: group.getBoundingClientRect().width, box: host.clientWidth, screen: window.innerHeight || 1 }),
      );
      observer.observe(host);
      observer.observe(group);
      destroyRef.onDestroy(() => observer.disconnect());
    });
  }

  protected logoFailed(s: LiveSponsorDto): void {
    this.failedLogos.update((set) => new Set(set).add(s.logoUrl));
  }
}
