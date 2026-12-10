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
import type { LiveDayDto, LiveRowDto, LiveSponsorDto } from '@mxpro/shared';
// Subcaminho só com a função (sem Zod): o bundle do telão continua leve.
import { slugify } from '@mxpro/shared/slug';
import { BrandLogo } from '../../../shared/brand-logo/brand-logo';
import { eventDayOf, formatEventClock } from '../../../shared/format/date-time';
import { msToDisplay } from '../../../shared/format/race-time';
import { ENDURO_REFRESH_MS, HEAT_RETRY_MS, LiveFeed } from '../live-feed.service';
import { ENDURO_LEGEND, type LiveRowView, enduroRowView, gapText, positionText, withMovement } from '../live.model';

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
 * Segue a bateria no ar; `?bateria=<id>` fixa uma bateria. Evento com Enduro e nenhuma bateria em prova:
 * roda pelas categorias de Enduro com a classificação do dia (provisória até oficializar).
 * `?categoria=<id do catálogo ou nome curto, ex.: mx2>` fixa uma categoria: a TV mostra só ela, sem rodízio (uma TV por categoria).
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
  readonly categoria = input<string>();

  protected readonly feed = inject(LiveFeed);
  private readonly document = inject(DOCUMENT);

  // --- categoria fixada ---
  /**
   * Id da categoria de `?categoria` quando ela existe no evento (enquanto o evento não chega, vale a da URL).
   * Aceita o id ou o nome curto (`mx2`, `master-35`), que é o que o link curto `/telao/<categoria>` usa.
   * Categoria desconhecida é ignorada: o telão volta ao normal em vez de ficar preso numa tela vazia.
   */
  private readonly pinnedCategory = computed(() => {
    const value = this.categoria();
    const event = this.feed.event();
    if (!value) return null;
    if (!event) return value;
    const slug = slugify(value);
    return (event.categories.find((c) => c.id === value) ?? event.categories.find((c) => slugify(c.name) === slug))?.id ?? null;
  });
  protected readonly pinnedCategoryName = computed(() => {
    const id = this.pinnedCategory();
    return id === null ? null : (this.feed.event()?.categories.find((c) => c.id === id)?.name ?? null);
  });
  private readonly pinnedEnduro = computed(() => {
    const id = this.pinnedCategory();
    return id !== null && this.feed.event()?.categories.find((c) => c.id === id)?.modality === 'ENDURO';
  });

  // --- qual bateria mostrar ---
  /**
   * A de `?bateria` quando ela existe no evento; senão a bateria no ar. Com categoria fixada: a bateria no ar
   * se ela tem a categoria; senão a que está em prova com ela; senão a última encerrada dela (o resultado
   * fica na TV até a próxima bateria da categoria largar).
   */
  private readonly heatId = computed(() => {
    const pinned = this.bateria();
    const event = this.feed.event();
    if (pinned && (!event || event.heats.some((h) => h.id === pinned) || this.feed.heats().has(pinned))) return pinned;
    const onAir = this.feed.onAirHeatId();
    const category = this.pinnedCategory();
    if (category === null) return onAir;
    if (!event || this.pinnedEnduro()) return null;
    const own = event.heats.filter((h) => h.categoryIds.includes(category));
    if (onAir !== null && own.some((h) => h.id === onAir)) return onAir;
    const running = own.find((h) => h.status === 'IN_PROGRESS');
    if (running) return running.id;
    const finished = own
      .filter((h) => h.status === 'FINISHED')
      .sort((a, b) => (b.startedAt ?? b.scheduledAt ?? 0) - (a.startedAt ?? a.scheduledAt ?? 0));
    return finished[0]?.id ?? null;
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

  // --- Enduro: sem bateria; classificação dos tempos digitados ---
  private readonly enduroCategories = computed(() => (this.feed.event()?.categories ?? []).filter((c) => c.modality === 'ENDURO'));
  /** A bateria no ar está correndo agora (bateria em prova tem prioridade sobre o Enduro). */
  private readonly heatInProgress = computed(() => {
    const id = this.feed.onAirHeatId();
    if (id === null) return false;
    const status = this.feed.heats().get(id)?.heat.status ?? this.feed.event()?.heats.find((h) => h.id === id)?.status;
    return status === 'IN_PROGRESS';
  });
  /**
   * Telas do rodízio: `null` = a bateria (a no ar ou a fixada); um id = aquela categoria de Enduro.
   * - bateria fixada na URL, bateria em prova ou evento sem Enduro: só a bateria;
   * - nenhuma bateria correu ainda (evento só de Enduro, ou antes da 1ª largada): só o Enduro;
   * - entre baterias: a última encerrada e, se o organizador ligou a opção, também o Enduro, alternando.
   */
  private readonly slides = computed<(string | null)[]>(() => {
    const category = this.pinnedCategory();
    if (category !== null) return [this.pinnedEnduro() ? category : null];
    const enduro = this.enduroCategories().map((c) => c.id);
    if (this.bateria() || enduro.length === 0 || this.heatInProgress()) return [null];
    if (this.feed.onAirHeatId() === null) return enduro;
    return this.feed.event()?.boardAlternatesEnduro ? [null, ...enduro] : [null];
  });
  private readonly slideIndex = signal(0);
  private readonly slide = computed(() => {
    const slides = this.slides();
    return slides[this.slideIndex() % slides.length] ?? null;
  });
  /** O Enduro entra no rodízio (busca as classificações mesmo quando a tela da vez é a bateria). */
  private readonly enduroInRotation = computed(() => this.slides().some((id) => id !== null));
  /**
   * Categorias de Enduro do rodízio. `equal`: o `slides` gera um array novo a cada recálculo; comparando o
   * conteúdo, a busca periódica só reinicia quando a lista muda de verdade.
   */
  private readonly enduroIds = computed(() => this.slides().filter((id): id is string => id !== null), {
    equal: (a, b) => a.length === b.length && a.every((id, i) => id === b[i]),
  });
  /** A tela da vez é uma categoria de Enduro. */
  protected readonly enduroMode = computed(() => this.slide() !== null);
  /** Dia mostrado: hoje (no fuso do evento) se for dia da prova; antes da prova, o 1º dia; depois, o último. */
  private readonly enduroDay = computed(() => {
    const event = this.feed.event();
    if (!event || event.days.length === 0) return null;
    const today = eventDayOf(Date.now(), event.timeZone);
    if (event.days.includes(today)) return today;
    return today < event.days[0]! ? event.days[0]! : event.days.at(-1)!;
  });
  private readonly enduroCategory = computed(() => {
    const id = this.slide();
    return id === null ? null : (this.enduroCategories().find((c) => c.id === id) ?? null);
  });
  /** Geral do dia de cada categoria de Enduro já buscada (`categoryId|dia`). */
  private readonly enduroStandings = signal<ReadonlyMap<string, LiveDayDto>>(new Map());
  private readonly enduroDto = computed(() => {
    const cat = this.enduroCategory();
    return cat ? (this.enduroStandings().get(`${cat.id}|${this.enduroDay()}`) ?? null) : null;
  });
  private readonly enduroRows = computed(() => (this.enduroDto()?.rows ?? []).map(enduroRowView));
  /** Ninguém tem tempo ainda: no lugar da lista de "-", o telão diz que aguarda os tempos. */
  protected readonly enduroWaiting = computed(() => (this.enduroDto()?.rows ?? []).every((r) => (r.enduro?.specials ?? []).every((t) => t === null)));
  protected readonly enduroSpecials = computed(() => this.enduroDto()?.specials ?? []);
  protected readonly enduroHasPenalty = computed(() => (this.enduroDto()?.rows ?? []).some((r) => (r.enduro?.chPenaltyMs ?? 0) > 0));
  protected readonly enduroLoading = computed(() => this.enduroDto() === null);
  protected readonly legend = ENDURO_LEGEND;

  // --- rodízio de categorias ---
  /** Com categoria fixada, só ela: uma categoria = sem rodízio. */
  private readonly categories = computed(() => {
    const all = this.dto()?.categories ?? [];
    const pinned = this.pinnedCategory();
    return pinned === null ? all : all.filter((c) => c.categoryId === pinned);
  });
  private readonly categoryCount = computed(() => this.categories().length);
  /** Volta para a primeira categoria sempre que a bateria mostrada muda. */
  private readonly categoryIndex = linkedSignal({ source: this.heatId, computation: () => 0 });
  private readonly category = computed(() => {
    const cats = this.categories();
    return cats.length ? cats[this.categoryIndex() % cats.length] : null;
  });
  /** Bateria + categoria: identifica "a mesma tabela" para a paginação e para o "subiu". */
  private readonly tableKey = computed(() =>
    this.enduroMode() ? `enduro|${this.enduroCategory()?.id ?? ''}|${this.enduroDay()}` : `${this.heatId()}|${this.category()?.categoryId ?? ''}`,
  );

  protected readonly header = computed(() => {
    if (this.enduroMode()) {
      const cat = this.enduroCategory();
      const dto = this.enduroDto();
      return { title: `${cat?.name ?? ''} - Enduro`, status: dto === null ? null : dto.official ? 'OFICIAL' : 'PROVISÓRIO' };
    }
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
  protected readonly pageCount = computed(() =>
    Math.max(1, Math.ceil((this.enduroMode() ? this.enduroRows().length : this.rows().length) / ROWS_PER_PAGE)),
  );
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
  protected readonly enduroPageRows = computed(() =>
    this.enduroRows().slice(this.currentPage() * ROWS_PER_PAGE, (this.currentPage() + 1) * ROWS_PER_PAGE),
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
      // Rodízio: as categorias da bateria uma a uma; depois da última, a próxima tela (Enduro ou bateria).
      const enduro = this.enduroMode();
      const slideCount = this.slides().length;
      const categoryCount = enduro ? 1 : this.categoryCount();
      if (slideCount < 2 && categoryCount < 2) return;
      // `untracked`: o nº de páginas muda a cada volta lançada; isso não deve reiniciar os timers.
      const dwell = Math.max(CATEGORY_ROTATION_MS, untracked(this.pageCount) * PAGE_ROTATION_MS);
      const categoryTimer = setTimeout(() => {
        if (!same()) return;
        clearInterval(pageTimer); // vence junto com a última página: a próxima categoria começa na página 1
        const lastCategory = untracked(this.categoryIndex) % categoryCount === categoryCount - 1;
        if (!enduro && !lastCategory) this.categoryIndex.update((i) => i + 1);
        else if (slideCount < 2) this.categoryIndex.update((i) => i + 1);
        else {
          // A bateria volta na próxima vez pela 1ª categoria.
          if (!enduro) this.categoryIndex.set(0);
          this.slideIndex.update((i) => i + 1);
        }
      }, dwell);
      onCleanup(() => clearTimeout(categoryTimer));
    });
    effect((onCleanup) => {
      if (this.sponsorGroupCount() < 2) return;
      const timer = setInterval(() => this.sponsorTick.update((i) => i + 1), SPONSOR_ROTATION_MS);
      onCleanup(() => clearInterval(timer));
    });

    // Enduro: busca a geral de TODAS as categorias de Enduro do dia (a próxima do rodízio já entra pronta) e de
    // novo a cada 30 s, que cobre o polling (sem avisos) e um aviso perdido.
    effect((onCleanup) => {
      const day = this.enduroDay();
      const ids = this.enduroIds();
      if (day === null || ids.length === 0) return;
      const fetchAll = () => ids.forEach((id) => this.fetchEnduro(id, day));
      untracked(fetchAll);
      const timer = setInterval(fetchAll, ENDURO_REFRESH_MS);
      onCleanup(() => clearInterval(timer));
    });
    // Tempos digitados (`day`) ou oficializou/reabriu (`official`): busca essa categoria na hora.
    effect(() => {
      const changes = [this.feed.dayChanged(), this.feed.officialChanged()];
      untracked(() => {
        if (!this.enduroInRotation()) return;
        for (const change of changes) {
          if (change && change.day === this.enduroDay() && this.enduroIds().includes(change.categoryId)) {
            this.fetchEnduro(change.categoryId, change.day);
          }
        }
      });
    });

    inject(DestroyRef).onDestroy(() => {
      clearTimeout(this.idleTimer);
      for (const timer of retries) clearTimeout(timer);
    });
  }

  /** Busca a geral de uma categoria de Enduro. Se falhar, a tela fica com a última e tenta no próximo ciclo. */
  private fetchEnduro(categoryId: string, day: string): void {
    this.feed
      .loadDay(categoryId, day)
      .then((dto) => this.enduroStandings.update((map) => new Map(map).set(`${categoryId}|${day}`, dto)))
      .catch(() => undefined);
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
