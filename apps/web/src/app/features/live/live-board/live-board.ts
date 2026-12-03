import {
  ChangeDetectionStrategy,
  Component,
  DOCUMENT,
  DestroyRef,
  computed,
  effect,
  inject,
  input,
  linkedSignal,
  signal,
  untracked,
} from '@angular/core';
import type { LiveRowDto, LiveSponsorDto } from '@mxpro/shared';
import { BrandLogo } from '../../../shared/brand-logo/brand-logo';
import { formatEventClock } from '../../../shared/format/date-time';
import { msToDisplay } from '../../../shared/format/race-time';
import { HEAT_RETRY_MS, LiveFeed } from '../live-feed.service';
import { type LiveRowView, gapText, positionText, withMovement } from '../live.model';

/** Linhas por página do telão. Mais que isso fica pequeno demais para ler de longe. */
export const ROWS_PER_PAGE = 10;
export const PAGE_ROTATION_MS = 10_000;
/**
 * Bateria com mais de uma categoria: tempo MÍNIMO de cada categoria na tela. Com mais páginas, a categoria
 * fica o tempo de mostrar todas uma vez: max(15 s, páginas × 10 s).
 */
export const CATEGORY_ROTATION_MS = 15_000;
/** Logos de patrocinadores por vez no rodapé, e tempo de cada grupo. */
export const SPONSORS_PER_PAGE = 4;
export const SPONSOR_ROTATION_MS = 10_000;
const CONTROLS_IDLE_MS = 3_000;

/**
 * Telão de resultado ao vivo (docs/arquitetura.md §4.4, PDF p. 7; spec 6a §5.4). Somente leitura, sem login.
 * Feito para TV: tipografia proporcional à tela, tema escuro fixo, sem interação obrigatória.
 * Segue a bateria no ar; `?bateria=<id>` fixa uma bateria.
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
  /**
   * `:eventId` e `?bateria` da URL chegam como `input()` pelo `withComponentInputBinding` (app.config.ts):
   * o router preenche os inputs com o mesmo nome do parâmetro. Sem isso, seria preciso ler o
   * `ActivatedRoute` e assinar os observables de parâmetros na mão.
   */
  readonly eventId = input.required<string>();
  readonly bateria = input<string>();

  protected readonly feed = inject(LiveFeed);
  private readonly document = inject(DOCUMENT);

  // --- qual bateria mostrar ---
  /** A de `?bateria` quando ela existe no evento; senão a bateria no ar. */
  private readonly heatId = computed(() => {
    const pinned = this.bateria();
    const event = this.feed.event();
    if (pinned && (!event || event.heats.some((h) => h.id === pinned) || this.feed.heats().has(pinned))) return pinned;
    return this.feed.onAirHeatId();
  });
  private readonly dto = computed(() => {
    const id = this.heatId();
    return id === null ? null : (this.feed.heats().get(id) ?? null);
  });
  /**
   * O GET do evento ainda não voltou (nem a classificação da bateria fixada): sem o evento, "nenhuma bateria
   * no ar" ainda não é verdade. Se o GET falhar ou o evento não existir, o feed segue tentando e o telão segue
   * em "Carregando…", como a página pública.
   */
  protected readonly loading = computed(() => this.feed.event() === null && this.dto() === null);
  protected readonly waitingNextHeat = computed(() => this.heatId() === null);
  /** Nome da bateria: do stream e, enquanto a classificação não chega, do resumo do evento. */
  private readonly heatName = computed(() => {
    const id = this.heatId();
    return this.dto()?.heat.name ?? this.feed.event()?.heats.find((h) => h.id === id)?.name ?? null;
  });

  // --- rodízio de categorias ---
  private readonly categories = computed(() => this.dto()?.categories ?? []);
  private readonly categoryCount = computed(() => this.categories().length);
  /** Volta para a primeira categoria sempre que a bateria mostrada muda. */
  private readonly categoryIndex = linkedSignal({ source: this.heatId, computation: () => 0 });
  private readonly category = computed(() => {
    const cats = this.categories();
    return cats.length ? cats[this.categoryIndex() % cats.length] : null;
  });
  /** Bateria + categoria: identifica "a mesma tabela" para a paginação e para o "subiu". */
  private readonly tableKey = computed(() => `${this.heatId()}|${this.category()?.categoryId ?? ''}`);

  protected readonly header = computed(() => {
    const name = this.heatName();
    if (name === null) return null;
    const cat = this.category();
    const dto = this.dto();
    let status: string | null = null;
    if (dto?.heat.finished) status = 'BANDEIRADA';
    else if (cat) status = `Volta ${cat.leaderLaps}${cat.totalLaps === null ? '' : '/' + cat.totalLaps}`;
    return { title: cat ? `${cat.categoryName} - ${name}` : name, status };
  });
  protected readonly unavailable = computed(() => this.category()?.unavailable ?? false);

  protected readonly updatedAt = computed(() => {
    const at = this.dto()?.updatedAt;
    return at ? formatEventClock(at, this.feed.event()?.timeZone ?? 'America/Sao_Paulo') : '';
  });

  /**
   * linkedSignal: como um computed, mas a função recebe também o valor ANTERIOR. É o que precisamos para
   * comparar a classificação nova com a de antes e marcar quem subiu (`withMovement`). Só compara dentro da
   * mesma bateria e categoria: ao trocar de tabela, ninguém "subiu".
   */
  private readonly rows = linkedSignal<{ key: string; rows: readonly LiveRowDto[] }, LiveRowView[]>({
    source: () => ({ key: this.tableKey(), rows: this.category()?.rows ?? [] }),
    computation: (next, previous) =>
      withMovement(previous && previous.source.key === next.key ? previous.source.rows : null, next.rows),
  });

  // --- paginação automática (dentro da categoria) ---
  /** Volta para a página 1 quando a tabela (bateria ou categoria) muda. */
  private readonly page = linkedSignal({ source: this.tableKey, computation: () => 0 });
  protected readonly pageCount = computed(() => Math.max(1, Math.ceil(this.rows().length / ROWS_PER_PAGE)));
  /** Página atual, sempre válida mesmo se o nº de pilotos diminuir. */
  protected readonly currentPage = computed(() => this.page() % this.pageCount());
  protected readonly pageRows = computed(() =>
    this.rows()
      .slice(this.currentPage() * ROWS_PER_PAGE, (this.currentPage() + 1) * ROWS_PER_PAGE)
      .map((r) => ({
        ...r,
        pos: positionText(r),
        best: r.bestLapMs === null ? '-' : msToDisplay(r.bestLapMs),
        gapText: gapText(r.gap),
      })),
  );
  protected readonly pages = computed(() => Array.from({ length: this.pageCount() }, (_, i) => i));

  // --- patrocinadores ---
  private readonly sponsorGroups = computed(() => chunk(this.feed.event()?.sponsors ?? [], SPONSORS_PER_PAGE));
  private readonly sponsorGroupCount = computed(() => this.sponsorGroups().length);
  private readonly sponsorTick = signal(0);
  protected readonly sponsorGroup = computed(() => {
    const groups = this.sponsorGroups();
    return groups.length ? groups[this.sponsorTick() % groups.length] : [];
  });
  /** Logos que falharam ao carregar: no lugar da imagem, o nome em texto. */
  protected readonly failedLogos = signal<ReadonlySet<string>>(new Set());

  // --- controles que somem (tela cheia) ---
  protected readonly controlsVisible = signal(false);
  private idleTimer?: ReturnType<typeof setTimeout>;
  /** Baterias já pedidas por GET (sai daqui quando o GET falha, para ser pedida de novo). */
  private readonly requested = new Set<string>();
  /** Muda quando uma nova tentativa de GET vence: faz o effect da busca rodar de novo. */
  private readonly retryTick = signal(0);

  constructor() {
    // Se a rota trocar de evento sem recriar o telão, o feed reconecta. `untracked`: o que o connect()
    // lê por dentro não vira dependência deste effect.
    effect(() => {
      const id = this.eventId();
      untracked(() => this.feed.connect(id));
    });
    // A bateria mostrada não veio pelo stream (ex.: `?bateria` de uma bateria já encerrada): busca por GET.
    // Se o GET falhar, tenta de novo em 5 s (a bateria que estiver na tela nessa hora).
    const retries = new Set<ReturnType<typeof setTimeout>>();
    effect(() => {
      this.retryTick();
      const id = this.heatId();
      if (id === null || this.feed.heats().has(id) || this.requested.has(id)) return;
      this.requested.add(id);
      void untracked(() =>
        this.feed.loadHeat(id).catch(() => {
          const timer = setTimeout(() => {
            retries.delete(timer);
            this.requested.delete(id);
            this.retryTick.update((n) => n + 1);
          }, HEAT_RETRY_MS);
          retries.add(timer);
        }),
      );
    });
    // Timers dentro de effect: o `onCleanup` roda antes da próxima execução e quando o telão é destruído,
    // então os timers recomeçam do zero a cada troca de tabela (bateria ou categoria) e nunca ficam soltos.
    // Páginas a cada 10 s; com 2+ categorias, a próxima entra depois de todas as páginas (mínimo 15 s).
    // A tabela pode trocar entre o disparo de um timer e a limpeza (que só vem na próxima detecção de
    // mudanças): por isso cada timer confere se a tabela ainda é a dele antes de mexer.
    effect((onCleanup) => {
      const key = this.tableKey();
      const same = () => untracked(this.tableKey) === key;
      const pageTimer = setInterval(() => same() && this.page.update((p) => p + 1), PAGE_ROTATION_MS);
      onCleanup(() => clearInterval(pageTimer));
      if (this.categoryCount() < 2) return;
      // `untracked`: o nº de páginas muda a cada volta lançada; isso não deve reiniciar os timers.
      const dwell = Math.max(CATEGORY_ROTATION_MS, untracked(this.pageCount) * PAGE_ROTATION_MS);
      const categoryTimer = setTimeout(() => {
        if (!same()) return;
        clearInterval(pageTimer); // vence junto com a última página: a próxima categoria começa na página 1
        this.categoryIndex.update((i) => i + 1);
      }, dwell);
      onCleanup(() => clearTimeout(categoryTimer));
    });
    effect((onCleanup) => {
      if (this.sponsorGroupCount() < 2) return;
      const timer = setInterval(() => this.sponsorTick.update((i) => i + 1), SPONSOR_ROTATION_MS);
      onCleanup(() => clearInterval(timer));
    });

    inject(DestroyRef).onDestroy(() => {
      clearTimeout(this.idleTimer);
      for (const timer of retries) clearTimeout(timer);
    });
  }

  /** Identifica o logo de um patrocinador (nome + URL) na lista de logos que falharam. */
  protected logoKey(s: LiveSponsorDto): string {
    return `${s.name}|${s.logoUrl}`;
  }

  protected logoFailed(s: LiveSponsorDto): void {
    this.failedLogos.update((set) => new Set(set).add(this.logoKey(s)));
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

function chunk<T>(items: readonly T[], size: number): T[][] {
  const groups: T[][] = [];
  for (let i = 0; i < items.length; i += size) groups.push(items.slice(i, i + size));
  return groups;
}
