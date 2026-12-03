import { httpResource } from '@angular/common/http';
import { ChangeDetectionStrategy, Component, computed, inject, input, signal, viewChild } from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import { CHAMPIONSHIP_TIEBREAK_LABELS, type ChampionshipDto, type ChampionshipStandingsDto, type StandingsRowDto } from '@mxpro/shared';
import { SessionService } from '../../../../core/auth/session.service';
import { toApiProblem } from '../../../../core/http/api-problem';
import { Button } from '../../../../shared/ui/button/button';
import { Table } from '../../../../shared/ui/table/table';
import { type TabItem, Tabs } from '../../../../shared/ui/tabs/tabs';
import { CHAMPIONSHIPS_URL } from '../../events/events-api';
import { ChampionshipApi, standingsUrl } from '../championship-api';
import { RulesDialog } from '../rules-dialog/rules-dialog';

/** O ranking é do Brasil inteiro no mesmo fuso do produto; o PDF e a planilha também usam São Paulo. */
const TIME_ZONE = 'America/Sao_Paulo';
const updatedFormat = new Intl.DateTimeFormat('pt-BR', {
  timeZone: TIME_ZONE, day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
});

/** "03/12/2026 14:30" */
export function formatUpdatedAt(instant: number): string {
  const parts = updatedFormat.formatToParts(new Date(instant));
  const get = (type: Intl.DateTimeFormatPartTypes) => parts.find((p) => p.type === type)?.value ?? '';
  return `${get('day')}/${get('month')}/${get('year')} ${get('hour')}:${get('minute')}`;
}

/** Temporada mais recente (empate: a primeira da lista). */
export function pickLatestChampionship(list: ChampionshipDto[]): ChampionshipDto | undefined {
  return list.reduce<ChampionshipDto | undefined>((best, c) => (!best || c.season > best.season ? c : best), undefined);
}

/**
 * Campeonato (/painel/campeonato): ranking por categoria, regras de descarte/desempate e exportação.
 * Quem calcula a classificação é a API (o mesmo cálculo da planilha e do PDF); aqui só se mostra.
 * O campeonato vai na URL (`?campeonato=`), como o evento nas outras telas.
 */
@Component({
  selector: 'app-championship-page',
  imports: [RouterLink, Button, Table, Tabs, RulesDialog],
  templateUrl: './championship-page.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ChampionshipPage {
  private readonly api = inject(ChampionshipApi);
  private readonly router = inject(Router);
  private readonly session = inject(SessionService);

  /** `?campeonato=<id>`. O Router entrega o query param direto no `input()` (withComponentInputBinding). */
  readonly campeonato = input<string>();

  /** Só o organizador edita regras; a API recusa os demais de qualquer jeito (isto é só a interface). */
  protected readonly canEdit = computed(() => this.session.user()?.role === 'ORGANIZER');

  protected readonly championships = httpResource<{ championships: ChampionshipDto[] }>(() => CHAMPIONSHIPS_URL);
  protected readonly list = computed(() => (this.championships.hasValue() ? this.championships.value().championships : []));
  protected readonly selectedId = computed(() => this.campeonato() ?? pickLatestChampionship(this.list())?.id);

  protected readonly standings = httpResource<ChampionshipStandingsDto>(() => {
    const id = this.selectedId();
    return id ? standingsUrl(id) : undefined;
  });
  /** Regras e nome vêm do ranking (já atualizados depois de salvar); antes dele chegar, da lista. */
  protected readonly championship = computed<ChampionshipDto | null>(
    () => (this.standings.hasValue() ? this.standings.value().championship : null) ?? this.list().find((c) => c.id === this.selectedId()) ?? null,
  );

  protected readonly categoryTabs = computed<TabItem[]>(() =>
    (this.standings.hasValue() ? this.standings.value().categories : []).map((c) => ({ id: c.categoryId, label: c.categoryName })),
  );
  private readonly categoryChoice = signal<string | null>(null);
  /** A aba escolhida, se ainda existir; senão a primeira (trocar de campeonato zera a escolha). */
  protected readonly categoryId = computed(() => {
    const tabs = this.categoryTabs();
    return tabs.find((t) => t.id === this.categoryChoice())?.id ?? tabs[0]?.id ?? '';
  });
  protected readonly category = computed(() => (this.standings.hasValue() ? this.standings.value().categories.find((c) => c.categoryId === this.categoryId()) : undefined) ?? null);

  protected readonly rulesLine = computed(() => {
    const c = this.championship();
    if (!c) return '';
    const discard = c.discardCount === 0 ? 'sem descarte' : `descarte de ${c.discardCount} ${c.discardCount === 1 ? 'etapa' : 'etapas'}`;
    return `${discard} · desempate: ${CHAMPIONSHIP_TIEBREAK_LABELS[c.tiebreak]}`;
  });
  protected readonly updatedLine = computed(() => {
    if (!this.standings.hasValue()) return '';
    const s = this.standings.value();
    return s.updatedAfterStage === null ? '' : `Atualizado após a Etapa ${s.updatedAfterStage} · ${formatUpdatedAt(s.computedAt)}`;
  });
  /** Nenhuma etapa oficializada: não há o que ranquear. */
  protected readonly isEmpty = computed(() => this.standings.hasValue() && this.standings.value().updatedAfterStage === null);

  protected readonly error = signal<string | null>(null);

  protected selectCategory(id: string): void {
    this.categoryChoice.set(id);
  }
  protected selectChampionship(id: string): void {
    this.categoryChoice.set(null);
    void this.router.navigate([], { queryParams: { campeonato: id }, replaceUrl: true });
  }
  protected championshipLabel(c: ChampionshipDto): string {
    return `${c.name} ${c.season}`;
  }

  /** Pontos de uma etapa na linha: "–" se a etapa não foi realizada na categoria, "(22)" se foi descartada. */
  protected cell(row: StandingsRowDto, stageNumber: number, held: boolean): string {
    if (!held) return '–';
    const c = row.stages.find((s) => s.stageNumber === stageNumber);
    if (!c) return '–';
    return c.discarded ? `(${c.points})` : String(c.points);
  }

  // ─── Exportar ───
  /** Enquanto houver download em andamento, os três botões ficam desabilitados (sem baixar duas vezes). */
  protected readonly downloading = signal(false);

  protected exportPdf(all: boolean): Promise<void> {
    const id = this.selectedId();
    return this.download((api) => api.downloadPdf(id!, all ? undefined : this.categoryId() || undefined), id);
  }
  protected exportXlsx(): Promise<void> {
    const id = this.selectedId();
    return this.download((api) => api.downloadXlsx(id!), id);
  }
  private async download(run: (api: ChampionshipApi) => Promise<void>, id: string | undefined): Promise<void> {
    if (!id || this.downloading()) return;
    this.error.set(null);
    this.downloading.set(true);
    try {
      await run(this.api);
    } catch (err) {
      this.error.set(toApiProblem(err).message);
    } finally {
      this.downloading.set(false);
    }
  }

  // ─── Editar regras ───
  private readonly rulesDialog = viewChild(RulesDialog);
  protected openRules(): void {
    this.rulesDialog()?.open();
  }
  protected reloadStandings(): void {
    this.standings.reload();
    this.championships.reload();
  }
}
