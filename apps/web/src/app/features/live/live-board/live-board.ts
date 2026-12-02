import { ChangeDetectionStrategy, Component, DOCUMENT, DestroyRef, computed, inject, linkedSignal, signal } from '@angular/core';
import type { LiveGap, LiveRowDto } from '@mxpro/shared';
import { BrandLogo } from '../../../shared/brand-logo/brand-logo';
import { formatGap, msToDisplay } from '../../../shared/format/race-time';
import { LiveApi } from '../live-api';
import { LiveFeed } from '../live-feed.service';
import { withMovement } from '../live.model';

/** Linhas por página do telão. Mais que isso fica pequeno demais para ler de longe. */
export const ROWS_PER_PAGE = 10;
export const PAGE_ROTATION_MS = 10_000;
const CONTROLS_IDLE_MS = 3_000;

const clockFormat = new Intl.DateTimeFormat('pt-BR', { timeStyle: 'medium' });

/** Diferença no formato do servidor → texto ("-", "+2.8", "+1 volta"). */
function gapText(gap: LiveGap | null): string {
  if (gap === null || gap.type === 'LEADER') return '-';
  return gap.type === 'LAPS' ? formatGap({ kind: 'laps', laps: gap.laps }) : formatGap({ kind: 'time', ms: gap.ms });
}

/**
 * Telão de resultado ao vivo (docs/arquitetura.md §4.4, PDF p. 7). Somente leitura, sem login.
 * Feito para TV: tipografia proporcional à tela, tema escuro fixo, sem interação obrigatória.
 */
@Component({
  selector: 'app-live-board',
  imports: [BrandLogo],
  templateUrl: './live-board.html',
  providers: [LiveFeed],
  host: { '(document:mousemove)': 'showControls()', '(document:keydown)': 'showControls()' },
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class LiveBoard {
  protected readonly feed = inject(LiveFeed);
  private readonly document = inject(DOCUMENT);

  // Provisório (Task 9 refaz): segue a bateria no ar e mostra a primeira categoria dela.
  private readonly onAirHeat = computed(() => {
    const id = this.feed.onAirHeatId();
    return id === null ? null : (this.feed.heats().get(id) ?? null);
  });
  private readonly category = computed(() => this.onAirHeat()?.categories[0] ?? null);
  protected readonly heat = computed(() => {
    const dto = this.onAirHeat();
    const cat = this.category();
    if (!dto || !cat) return null;
    return {
      categoryName: cat.categoryName,
      label: dto.heat.name,
      leaderLaps: cat.leaderLaps,
      totalLaps: cat.totalLaps,
      finished: dto.heat.finished,
    };
  });
  protected readonly sponsors = computed(() => this.feed.event()?.sponsors ?? []);
  protected readonly updatedAt = computed(() => {
    const at = this.onAirHeat()?.updatedAt;
    return at ? clockFormat.format(at) : '';
  });
  /**
   * linkedSignal: como um computed, mas a função recebe também o valor ANTERIOR. É o que precisamos para
   * comparar a classificação nova com a de antes e marcar quem subiu (`withMovement`).
   */
  private readonly rows = linkedSignal<readonly LiveRowDto[], ReturnType<typeof withMovement>>({
    source: () => this.category()?.rows ?? [],
    computation: (next, previous) => withMovement(previous?.source ?? null, next),
  });

  // --- paginação automática ---
  private readonly page = signal(0);
  protected readonly pageCount = computed(() => Math.max(1, Math.ceil(this.rows().length / ROWS_PER_PAGE)));
  /** Página atual, sempre válida mesmo se o nº de pilotos diminuir. */
  protected readonly currentPage = computed(() => this.page() % this.pageCount());
  protected readonly pageRows = computed(() =>
    this.rows()
      .slice(this.currentPage() * ROWS_PER_PAGE, (this.currentPage() + 1) * ROWS_PER_PAGE)
      .map((r) => ({ ...r, best: r.bestLapMs === null ? '-' : msToDisplay(r.bestLapMs), gapText: gapText(r.gap) })),
  );
  protected readonly pages = computed(() => Array.from({ length: this.pageCount() }, (_, i) => i));

  // --- controles que somem (tela cheia) ---
  protected readonly controlsVisible = signal(false);
  private idleTimer?: ReturnType<typeof setTimeout>;

  constructor() {
    // Provisório (Task 9 usa o evento da rota): acompanha o evento publicado mais próximo de hoje.
    inject(LiveApi).current().then(
      (eventId) => eventId && this.feed.connect(eventId),
      () => undefined,
    );
    const rotation = setInterval(() => this.page.update((p) => p + 1), PAGE_ROTATION_MS);
    inject(DestroyRef).onDestroy(() => {
      clearInterval(rotation);
      clearTimeout(this.idleTimer);
    });
  }

  protected showControls(): void {
    this.controlsVisible.set(true);
    clearTimeout(this.idleTimer);
    this.idleTimer = setTimeout(() => this.controlsVisible.set(false), CONTROLS_IDLE_MS);
  }

  protected toggleFullscreen(): void {
    if (this.document.fullscreenElement) void this.document.exitFullscreen();
    else void this.document.documentElement.requestFullscreen?.().catch(() => undefined);
  }
}
