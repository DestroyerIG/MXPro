import { httpResource } from '@angular/common/http';
import { ChangeDetectionStrategy, Component, DOCUMENT, computed, inject, input, signal, viewChild } from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import type { CategoryDaySummaryDto, EventDto } from '@mxpro/shared';
import { slugify } from '@mxpro/shared/slug';
import { SessionService } from '../../../../core/auth/session.service';
import { toApiProblem } from '../../../../core/http/api-problem';
import { formatCalendarDay, formatDateRange } from '../../../../shared/format/date-time';
import { Button } from '../../../../shared/ui/button/button';
import { StatusBadge } from '../../../../shared/ui/status-badge/status-badge';
import { Table } from '../../../../shared/ui/table/table';
import { type TabItem, Tabs } from '../../../../shared/ui/tabs/tabs';
import { pickDefaultEvent, todayInDefaultZone } from '../../event-dashboard/event-dashboard.service';
import { EVENT_STATUS } from '../../events/event-status';
import { EVENTS_URL } from '../../events/events-api';
import { LIVE_API_URL } from '../../../live/live-api';
import { stateBadge } from '../category-day-state';
import { ReopenDialog } from '../reopen-dialog/reopen-dialog';
import { type OfficialFormat, ResultsApi, resultsUrl } from '../results-api';

/**
 * Resultados (/painel/resultados): uma linha por categoria no dia, com o estado, os selos de pendência
 * e os atalhos para revisar, baixar e reabrir o oficial. O evento vai na URL (`?evento=`), como nas outras telas.
 */
@Component({
  selector: 'app-results-list',
  imports: [RouterLink, Button, StatusBadge, Table, Tabs, ReopenDialog],
  templateUrl: './results-list.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ResultsList {
  private readonly api = inject(ResultsApi);
  private readonly router = inject(Router);
  private readonly session = inject(SessionService);
  private readonly document = inject(DOCUMENT);
  /** A secretaria só digita tempos do enduro; revisão, PDF, planilha e reabrir são do organizador. */
  protected readonly isOrganizer = computed(() => this.session.user()?.role === 'ORGANIZER');

  /** `?evento=<id>`. */
  readonly evento = input<string>();

  protected readonly events = httpResource<{ events: EventDto[] }>(() => EVENTS_URL);
  protected readonly eventList = computed(() => (this.events.hasValue() ? this.events.value().events : []));
  protected readonly selectedId = computed(() => this.evento() ?? pickDefaultEvent(this.eventList(), todayInDefaultZone())?.id);
  protected readonly selectedEvent = computed(() => this.eventList().find((e) => e.id === this.selectedId()) ?? null);

  protected readonly summaries = httpResource<CategoryDaySummaryDto[]>(() => {
    const id = this.selectedId();
    return id ? resultsUrl(id) : undefined;
  });
  private readonly all = computed(() => (this.summaries.hasValue() ? this.summaries.value() : []));

  /** Dias que têm categoria, em ordem; viram as abas. */
  protected readonly dayTabs = computed<TabItem[]>(() =>
    [...new Set(this.all().map((s) => s.day))].sort().map((day) => ({ id: day, label: formatCalendarDay(day) })),
  );
  private readonly dayChoice = signal<string | null>(null);
  /** O dia escolhido, se ainda existir; senão o primeiro. (`linkedSignal` seria a alternativa, mas aqui a escolha some sozinha se o dia sumir.) */
  protected readonly day = computed(() => {
    const choice = this.dayChoice();
    const tabs = this.dayTabs();
    return tabs.find((t) => t.id === choice)?.id ?? tabs[0]?.id ?? '';
  });

  protected readonly rows = computed(() =>
    this.all()
      .filter((s) => s.day === this.day())
      .map((s) => {
        // Enduro não tem bateria: o item abre a grade de tempos em vez da revisão.
        const enduro = s.modality === 'ENDURO';
        return {
          ...s,
          enduro,
          badge: stateBadge(s),
          finished: enduro ? 'Tempos digitados' : `${s.heatsFinished}/${s.heatsTotal} ${s.heatsTotal === 1 ? 'bateria encerrada' : 'baterias encerradas'}`,
        };
      }),
  );

  protected readonly error = signal<string | null>(null);

  /** Categorias do evento (de todos os dias, sem repetir), para fixar uma no telão. */
  protected readonly boardCategories = computed(() => {
    const seen = new Map<string, string>();
    for (const s of this.all()) if (!seen.has(s.categoryId)) seen.set(s.categoryId, s.categoryName);
    return [...seen].map(([id, name]) => ({ id, name }));
  });
  /** Categoria fixada no link do telão (`?categoria=`); vazio = todas, em rodízio. */
  protected readonly boardCategory = signal('');

  /** Links públicos do evento escolhido (endereço completo, para colar no navegador da TV). */
  protected readonly liveLinks = computed(() => {
    const e = this.selectedEvent();
    if (!e) return null;
    const page = new URL(`ao-vivo/${e.id}`, this.document.baseURI).href;
    const category = this.boardCategories().some((c) => c.id === this.boardCategory()) ? this.boardCategory() : '';
    const board = `${page}/telao${category ? `?categoria=${encodeURIComponent(category)}` : ''}`;
    return { page, board, short: this.shortBoard(e.id, category), published: e.status === 'PUBLISHED' || e.status === 'FINISHED' };
  });

  /**
   * Evento que o link curto `/telao` abre (o publicado mais próximo de hoje). O link curto só aparece
   * para esse evento: em outro, a TV abriria a prova errada.
   */
  private readonly liveCurrent = httpResource<{ eventId: string | null }>(() => `${LIVE_API_URL}/current`);

  /**
   * Endereço curto, sem `https://`, para digitar no navegador da TV: `site/telao` ou `site/telao/mx2`.
   * Com a categoria fixada, usa o nome curto dela; se outro nome der o mesmo nome curto, não oferece.
   */
  private shortBoard(eventId: string, categoryId: string): string | null {
    if (!this.liveCurrent.hasValue() || this.liveCurrent.value().eventId !== eventId) return null;
    const url = new URL('telao', this.document.baseURI);
    const base = `${url.host}${url.pathname}`;
    if (!categoryId) return base;
    const name = this.boardCategories().find((c) => c.id === categoryId)?.name ?? '';
    const slug = slugify(name);
    const clash = this.boardCategories().filter((c) => slugify(c.name) === slug).length > 1;
    return slug && !clash ? `${base}/${slug}` : null;
  }
  /** "Link copiado!" por 2 s depois de copiar. */
  protected readonly copied = signal(false);
  private copiedTimer?: ReturnType<typeof setTimeout>;

  protected async copy(link: string): Promise<void> {
    try {
      await navigator.clipboard.writeText(link);
      this.copied.set(true);
      clearTimeout(this.copiedTimer);
      this.copiedTimer = setTimeout(() => this.copied.set(false), 2_000);
    } catch {
      this.error.set('Não foi possível copiar. Use "Abrir telão" e copie o endereço da barra do navegador.');
    }
  }

  protected selectDay(day: string): void {
    this.dayChoice.set(day);
  }

  protected selectEvent(id: string): void {
    this.dayChoice.set(null);
    this.boardCategory.set('');
    void this.router.navigate([], { queryParams: { evento: id }, replaceUrl: true });
  }

  protected eventLabel(e: EventDto): string {
    return `${e.name} (${formatDateRange(e.startDate, e.endDate)})${e.status === 'PUBLISHED' ? '' : ` - ${EVENT_STATUS[e.status].label}`}`;
  }

  /** Download em andamento: enquanto houver um, os botões PDF e Planilha ficam desabilitados (sem baixar duas vezes). */
  protected readonly downloading = signal(false);

  protected async download(row: CategoryDaySummaryDto, format: OfficialFormat): Promise<void> {
    const id = this.selectedId();
    if (!id || !row.current || this.downloading()) return;
    this.error.set(null);
    this.downloading.set(true);
    try {
      await this.api.downloadOfficial(id, row.current.id, format);
    } catch (err) {
      this.error.set(toApiProblem(err).message);
    } finally {
      this.downloading.set(false);
    }
  }

  // ─── Reabrir (mesmo diálogo da revisão) ───
  private readonly reopenDialog = viewChild(ReopenDialog);
  protected readonly reopenTarget = signal<CategoryDaySummaryDto | null>(null);

  protected openReopen(row: CategoryDaySummaryDto): void {
    this.reopenTarget.set(row);
    this.reopenDialog()?.open();
  }
}
