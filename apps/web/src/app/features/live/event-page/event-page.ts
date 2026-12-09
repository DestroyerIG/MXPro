import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  computed,
  effect,
  inject,
  input,
  linkedSignal,
  resource,
  signal,
  untracked,
} from '@angular/core';
import type { LiveCategoryDto, LiveDayDto, LiveDayRowDto, LiveHeatDto, LiveHeatStatus, LiveHeatSummaryDto } from '@mxpro/shared';
import { BrandLogo } from '../../../shared/brand-logo/brand-logo';
import { Button } from '../../../shared/ui/button/button';
import { formatCalendarDay, formatEventClock, formatEventTime } from '../../../shared/format/date-time';
import { plural } from '../../../shared/format/plural';
import { StatusBadge, type StatusTone } from '../../../shared/ui/status-badge/status-badge';
import { Table } from '../../../shared/ui/table/table';
import { type TabItem, Tabs } from '../../../shared/ui/tabs/tabs';
import { officialPdfUrl } from '../live-api';
import { ENDURO_REFRESH_MS, HEAT_RETRY_MS, LiveFeed } from '../live-feed.service';
import { ENDURO_LEGEND, enduroRowView, positionText } from '../live.model';
import { LiveTable } from '../live-table/live-table';

/**
 * Bateria vista pela página: o resumo do GET do evento + a classificação mais nova que chegou (se chegou).
 * O status vem da fonte mais nova: em SSE, a classificação empurrada pelo stream (o resumo só é relido de
 * tempos em tempos); em polling, o resumo, relido a cada 3 s (a classificação guardada de uma bateria fora
 * do ar pode ser velha).
 */
interface HeatView {
  summary: LiveHeatSummaryDto;
  status: LiveHeatStatus;
  /**
   * Dia da bateria (AAAA-MM-DD), também primeiro do stream: uma bateria sem horário tem `day` null no
   * resumo e ganha o dia quando larga. Null = sem horário e sem largada: aparece em qualquer dia.
   */
  day: string | null;
  dto: LiveHeatDto | null;
}

/** O que mostrar de uma bateria numa categoria. */
type HeatPanel =
  | { kind: 'waiting'; scheduled: string | null }
  | { kind: 'loading' }
  | { kind: 'unavailable' }
  | { kind: 'no-rows' }
  | { kind: 'table'; category: LiveCategoryDto; lapLabel: string };

/** Agrupamento das buscas da geral do dia depois da bandeirada (ver `dayParams`). */
export const DAY_REFETCH_DEBOUNCE_MS = 2_000;
/** Geral do dia que não veio (erro no GET): nova tentativa depois deste tempo. */
export const DAY_RETRY_MS = 5_000;

const STATUS_BADGE: Record<LiveHeatStatus, { label: string; tone: StatusTone }> = {
  SCHEDULED: { label: 'Aguardando', tone: 'idle' },
  IN_PROGRESS: { label: 'Em prova', tone: 'ok' },
  FINISHED: { label: 'Encerrada', tone: 'idle' },
};

/**
 * Página pública do evento ao vivo, para celular (docs/arquitetura.md §4.4; spec 6a §5.4).
 * Somente leitura e sem login: abas por categoria; em cada uma, a bateria no ar (ou a próxima),
 * as encerradas do dia recolhidas e a geral do dia.
 */
@Component({
  selector: 'app-live-event-page',
  imports: [BrandLogo, Button, LiveTable, StatusBadge, Table, Tabs],
  templateUrl: './event-page.html',
  providers: [LiveFeed],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class EventPage {
  /** `:eventId` da URL, entregue como `input()` pelo `withComponentInputBinding` (app.config.ts). */
  readonly eventId = input.required<string>();

  protected readonly feed = inject(LiveFeed);
  protected readonly event = this.feed.event;
  private readonly timeZone = computed(() => this.event()?.timeZone ?? 'America/Sao_Paulo');

  private readonly heatViews = computed<HeatView[]>(() => {
    const received = this.feed.heats();
    const polling = this.feed.mode() === 'polling';
    return (this.event()?.heats ?? []).map((summary) => {
      const dto = received.get(summary.id) ?? null;
      const status = polling ? summary.status : (dto?.heat.status ?? summary.status);
      return { summary, dto, status, day: dto?.heat.day ?? summary.day };
    });
  });

  /** Selo "AO VIVO" do cabeçalho: alguma bateria do evento em andamento. */
  protected readonly live = computed(() => this.heatViews().some((h) => h.status === 'IN_PROGRESS'));

  // --- abas de categoria ---
  protected readonly categoryTabs = computed<TabItem[]>(() =>
    (this.event()?.categories ?? []).map((c) => ({ id: c.id, label: c.name })),
  );
  /**
   * linkedSignal: um signal que o usuário pode trocar (clicando na aba), mas que se recalcula quando a
   * fonte muda. Aqui mantém a categoria escolhida enquanto ela existir; senão volta para a primeira.
   */
  protected readonly category = linkedSignal<TabItem[], string>({
    source: this.categoryTabs,
    computation: (tabs, previous) =>
      previous && tabs.some((t) => t.id === previous.value) ? previous.value : (tabs[0]?.id ?? ''),
  });

  // --- dia ---
  protected readonly dayTabs = computed<TabItem[]>(() => {
    const days = this.event()?.days ?? [];
    return days.length > 1 ? days.map((d) => ({ id: d, label: formatCalendarDay(d) })) : [];
  });
  /** Dia que o usuário escolheu no seletor (null = seguir o dia da prova). */
  private readonly pickedDay = signal<string | null>(null);
  /** Sem escolha: o dia da bateria no ar; senão o primeiro dia que ainda tem bateria por correr; senão o último. */
  private readonly defaultDay = computed(() => {
    const days = this.event()?.days ?? [];
    const views = this.heatViews();
    const onAir = views.find((h) => h.summary.id === this.feed.onAirHeatId());
    if (onAir?.day && days.includes(onAir.day)) return onAir.day;
    return days.find((d) => views.some((h) => h.day === d && h.status !== 'FINISHED')) ?? days.at(-1) ?? '';
  });
  protected readonly day = computed(() => {
    const picked = this.pickedDay();
    return picked && this.event()?.days.includes(picked) ? picked : this.defaultDay();
  });

  // --- enduro: sem bateria; classificação dos tempos digitados (provisória até oficializar) ---
  /** Enduro: o tempo é digitado, não há bateria; a categoria mostra a geral do dia e, oficializada, o PDF. */
  protected readonly isEnduro = computed(() => this.event()?.categories.find((c) => c.id === this.category())?.modality === 'ENDURO');
  /** Link do PDF oficial do enduro neste dia (nulo enquanto não houver revisão oficial vigente). */
  protected readonly enduroPdfUrl = computed(() => {
    const category = this.category();
    const day = this.day();
    const official = this.event()?.officials.some((o) => o.categoryId === category && o.day === day);
    return official ? officialPdfUrl(this.eventId(), category, day) : null;
  });

  // --- baterias da categoria no dia ---
  private readonly categoryHeats = computed(() =>
    this.heatViews().filter(
      (h) => (h.day === null || h.day === this.day()) && h.summary.categoryIds.includes(this.category()),
    ),
  );
  /** A bateria no ar, se tiver esta categoria; senão a próxima da categoria que ainda não terminou. */
  protected readonly mainHeat = computed(() => {
    const heats = this.categoryHeats();
    return heats.find((h) => h.summary.id === this.feed.onAirHeatId()) ?? heats.find((h) => h.status !== 'FINISHED') ?? null;
  });
  protected readonly mainPanel = computed(() => {
    const heat = this.mainHeat();
    return heat ? this.panel(heat) : null;
  });
  protected readonly closedHeats = computed(() =>
    this.categoryHeats()
      .filter((h) => h.status === 'FINISHED' && h.summary.id !== this.mainHeat()?.summary.id)
      .map((h) => ({ id: h.summary.id, name: h.summary.name, panel: this.panel(h) })),
  );

  // --- geral do dia ---
  /**
   * Chave da busca da geral do dia: categoria, dia, o status de cada bateria e o CONTEÚDO das encerradas.
   * Depois da bandeirada o pelotão ainda completa a última volta, e penalidade ou DSQ podem chegar: isso
   * muda a geral, então a assinatura das linhas das encerradas entra na chave. As voltas de uma bateria em
   * prova não entram (seria um GET por espectador a cada lote), nem a `version` (sobe sem mudar nada no
   * polling). A revisão oficial vigente da categoria no dia (do resumo do evento) entra na base: oficializar
   * ou reabrir busca na hora, mesmo em polling, quando a mensagem `official` do stream não chega.
   * O `equal` compara pela chave, então um signal novo com o mesmo conteúdo não dispara a busca.
   */
  private readonly dayRequest = computed(
    () => {
      const category = this.category();
      const day = this.day();
      if (!this.event() || !category || !day) return undefined;
      const heats = this.categoryHeats();
      const revision = this.event()?.officials.find((o) => o.categoryId === category && o.day === day)?.revision ?? 0;
      const base = `${category}|${day}|rev${revision}|${heats.map((h) => `${h.summary.id}:${h.status}`).join(',')}`;
      const finished = heats
        .filter((h) => h.status === 'FINISHED')
        .map((h) => rowsSignature(h.dto, category))
        .join(',');
      return { category, day, base, key: `${base}|${finished}` };
    },
    { equal: (a, b) => a?.key === b?.key },
  );
  /**
   * Parâmetros que a busca usa de fato. Aba, dia ou status de bateria (largada, bandeirada) mudaram: na hora.
   * Só o conteúdo das encerradas mudou (passagens, penalidade, DSQ depois da bandeirada): espera 2 s sem
   * novidade (debounce), para uma rajada de cruzamentos virar um GET só, com o estado depois do último.
   */
  private readonly dayParams = signal<{ category: string; day: string; base: string; key: string } | undefined>(undefined, {
    equal: (a, b) => a?.key === b?.key,
  });
  /**
   * resource(): liga um signal (`params`) a uma busca assíncrona (`loader`). Quando os parâmetros mudam,
   * busca de novo e expõe `value()`/`isLoading()`/`error()` como signals. `undefined` = não busca.
   */
  protected readonly dayStandings = resource({
    params: () => {
      const params = this.dayParams();
      // `reload` muda os parâmetros sem mudar a chave: busca de novo na hora (aviso `official`, nova tentativa).
      return params && { ...params, reload: this.dayReload() };
    },
    loader: ({ params }) => this.feed.loadDay(params.category, params.day),
  });
  /**
   * Força uma nova busca da geral do dia. Um contador nos parâmetros, e não `dayStandings.reload()`: o `reload`
   * não faz nada enquanto uma busca está em andamento, e essa busca pode ter saído antes da oficialização.
   */
  private readonly dayReload = signal(0);
  /** A última busca da geral do dia falhou (a página tenta de novo em `DAY_RETRY_MS`). */
  protected readonly dayError = computed(() => this.dayStandings.status() === 'error');
  /**
   * Ao mudar a chave, o `resource` volta a "carregando" e perde o valor; a geral sumiria e voltaria a cada
   * passagem depois da bandeirada. O linkedSignal guarda a última geral que chegou até a nova vir.
   */
  private readonly lastDayStandings = linkedSignal<LiveDayDto | undefined, LiveDayDto | undefined>({
    source: () => (this.dayStandings.hasValue() ? this.dayStandings.value() : undefined),
    computation: (next, previous) => next ?? previous?.value,
  });
  protected readonly dayTable = computed(() => {
    const standings = this.lastDayStandings();
    // A última geral só vale para a mesma categoria e o mesmo dia (ao trocar de aba, não mostra a de outra).
    if (!standings || standings.categoryId !== this.category() || standings.day !== this.day()) return null;
    if (standings.rows.length === 0) return null;
    const names = new Map(this.heatViews().map((h) => [h.summary.id, h.summary.name]));
    return {
      // Sem revisão oficial vigente, a geral é provisória (mesmo com todas as baterias encerradas).
      official: standings.official,
      pdfUrl: standings.official ? officialPdfUrl(this.eventId(), standings.categoryId, standings.day) : null,
      heatNames: standings.heatIds.map((id, i) => names.get(id) ?? `Bateria ${i + 1}`),
      rows: standings.rows.map((r) => ({ ...r, pos: r.position === null ? '-' : String(r.position), cells: dayCells(r) })),
    };
  });

  /** Geral do Enduro na categoria e no dia em tela (mesma busca da geral do dia, linhas com os tempos). */
  protected readonly enduroTable = computed(() => {
    const standings = this.lastDayStandings();
    if (!this.isEnduro() || !standings || standings.categoryId !== this.category() || standings.day !== this.day()) return null;
    return {
      official: standings.official,
      specials: standings.specials ?? [],
      // Coluna de penalidade dos CH só quando alguém foi penalizado: no celular, cada coluna conta.
      hasPenalty: standings.rows.some((r) => (r.enduro?.chPenaltyMs ?? 0) > 0),
      rows: standings.rows.map(enduroRowView),
    };
  });
  protected readonly legend = ENDURO_LEGEND;

  // --- aviso de desatualização ---
  protected readonly staleMessage = computed(() => {
    if (!this.feed.stale()) return null;
    const updatedAt = this.mainHeat()?.dto?.updatedAt ?? Math.max(0, ...[...this.feed.heats().values()].map((h) => h.updatedAt));
    return updatedAt > 0
      ? `Sem conexão. Classificação atualizada às ${formatEventClock(updatedAt, this.timeZone())}; reconectando…`
      : 'Sem conexão. Reconectando…';
  });

  protected readonly badge = STATUS_BADGE;
  /** Baterias já pedidas por GET (sai daqui quando o GET falha, para ser pedida de novo). */
  private readonly requested = new Set<string>();
  /** Muda quando uma nova tentativa de GET vence: faz o effect da busca rodar de novo. */
  private readonly retryTick = signal(0);

  constructor() {
    // Debounce com effect: cada mudança da chave cancela (onCleanup) o timer da anterior; só a última vence.
    effect((onCleanup) => {
      const next = this.dayRequest();
      const current = untracked(this.dayParams);
      if (!next || !current || next.base !== current.base) {
        this.dayParams.set(next);
        return;
      }
      const timer = setTimeout(() => this.dayParams.set(next), DAY_REFETCH_DEBOUNCE_MS);
      onCleanup(() => clearTimeout(timer));
    });
    // effect(): roda de novo quando o signal lido muda. Se a rota trocar de evento sem recriar a página,
    // o feed reconecta. `untracked`: o que o connect() lê por dentro não vira dependência deste effect.
    effect(() => {
      const id = this.eventId();
      untracked(() => this.feed.connect(id));
    });
    // A bateria principal já largou, mas a classificação dela ainda não chegou pelo stream
    // (ex.: outra bateria está no ar): busca por GET. Se falhar, tenta de novo em 5 s.
    const retries = new Set<ReturnType<typeof setTimeout>>();
    effect(() => {
      this.retryTick();
      const heat = this.mainHeat();
      if (!heat || heat.dto || heat.status === 'SCHEDULED' || this.requested.has(heat.summary.id)) return;
      const id = heat.summary.id;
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
    // Oficializou ou reabriu a categoria do dia em tela: busca a geral na hora, sem o agrupamento de 2 s.
    // A aba e o dia ficam fora das dependências (`untracked`): trocar de aba não é um aviso novo.
    effect(() => {
      const change = this.feed.officialChanged();
      if (!change) return;
      untracked(() => {
        if (change.categoryId === this.category() && change.day === this.day()) this.dayReload.update((n) => n + 1);
      });
    });
    // Tempos do Enduro digitados (aviso `day`): busca a geral da categoria em tela na hora.
    effect(() => {
      const change = this.feed.dayChanged();
      if (!change) return;
      untracked(() => {
        if (change.categoryId === this.category() && change.day === this.day()) this.dayReload.update((n) => n + 1);
      });
    });
    // Enduro em tela: busca de novo a cada 30 s, para o polling (sem avisos) e para um aviso perdido.
    effect((onCleanup) => {
      if (!this.isEnduro()) return;
      const timer = setInterval(() => this.dayReload.update((n) => n + 1), ENDURO_REFRESH_MS);
      onCleanup(() => clearInterval(timer));
    });
    // A geral do dia não veio: tenta de novo em 5 s (o onCleanup cancela se a página sair ou a busca mudar).
    effect((onCleanup) => {
      if (!this.dayError()) return;
      const timer = setTimeout(() => this.dayReload.update((n) => n + 1), DAY_RETRY_MS);
      onCleanup(() => clearTimeout(timer));
    });
    // DestroyRef: a página saiu antes de a nova tentativa vencer; o timer não pode ficar solto.
    inject(DestroyRef).onDestroy(() => {
      for (const timer of retries) clearTimeout(timer);
    });
  }

  protected pickDay(day: string): void {
    this.pickedDay.set(day);
  }

  /**
   * Bateria encerrada recolhida em `<details>`: o conteúdo só é buscado quando a pessoa abre
   * (o evento `toggle` dispara ao abrir e ao fechar). Quem não abre não gasta rede.
   */
  protected onToggle(heatId: string, event: Event): void {
    const open = (event.target as HTMLDetailsElement).open;
    // Se o GET falhar, a pessoa fecha e abre de novo para tentar outra vez.
    if (open && !this.feed.heats().has(heatId)) this.feed.loadHeat(heatId).catch(() => undefined);
  }

  private panel(heat: HeatView): HeatPanel {
    if (heat.status === 'SCHEDULED') {
      const at = heat.summary.scheduledAt;
      return { kind: 'waiting', scheduled: at === null ? null : formatEventTime(at, this.timeZone()) };
    }
    const category = heat.dto?.categories.find((c) => c.categoryId === this.category());
    if (!category) return { kind: 'loading' };
    if (category.unavailable) return { kind: 'unavailable' };
    if (category.rows.length === 0) return { kind: 'no-rows' };
    const lapLabel =
      category.totalLaps === null
        ? plural(category.leaderLaps, 'volta', 'voltas')
        : `Volta ${category.leaderLaps}/${category.totalLaps}`;
    return { kind: 'table', category, lapLabel };
  }
}

/** Assinatura das linhas de uma categoria na bateria: muda quando volta, posição, status ou penalidade mudam. */
function rowsSignature(dto: LiveHeatDto | null, categoryId: string): string {
  const rows = dto?.categories.find((c) => c.categoryId === categoryId)?.rows ?? [];
  return rows.map((r) => `${r.raceNumber}/${r.laps}/${r.position ?? '-'}/${r.status}/${r.penaltyMs}`).join(';');
}

/** Uma célula por bateria do dia: os pontos, ou DSQ/NC/DNS; "-" se o piloto não correu essa bateria. */
function dayCells(row: LiveDayRowDto): string[] {
  return row.heats.map((h) => {
    if (h === null) return '-';
    return h.status === 'CLASSIFIED' ? String(h.points) : positionText({ position: h.position, status: h.status });
  });
}
