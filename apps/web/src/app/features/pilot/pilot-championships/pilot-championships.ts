import { httpResource } from '@angular/common/http';
import { ChangeDetectionStrategy, Component, computed, inject, input } from '@angular/core';
import { Router } from '@angular/router';
import type { CategoryStandingsDto, PilotSummaryDto } from '@mxpro/shared';
import { toApiProblem } from '../../../core/http/api-problem';
import { StandingsTable } from '../../championship/standings-table/standings-table';
import { PILOT_SUMMARY_URL, pilotStandingsUrl } from '../pilot-api';

/**
 * Campeonatos (/piloto/campeonatos): o ranking da categoria do piloto, a mesma tabela do painel.
 * A escolha (`?campeonato=&categoria=`) fica na URL: o Router entrega os query params direto nos
 * `input()` (withComponentInputBinding), e o link "Ver ranking" do Resumo já chega aqui selecionado.
 */
@Component({
  selector: 'app-pilot-championships',
  imports: [StandingsTable],
  template: `
    @if (summary.hasValue()) {
      @if (options().length) {
        @if (options().length > 1) {
          <div class="mb-3 flex items-center gap-2">
            <label for="pilot-ranking-select" class="shrink-0 text-xs font-bold text-ink-2">Ver ranking</label>
            <select
              id="pilot-ranking-select"
              class="h-9 min-w-0 flex-1 rounded-md border border-control bg-surface px-2 text-sm text-ink"
              (change)="choose($any($event.target).value)"
            >
              @for (o of options(); track o.key) {
                <option [value]="o.key" [selected]="o.key === selected()?.key">{{ o.label }}</option>
              }
            </select>
          </div>
        } @else {
          <h2 class="mb-3 font-bold">{{ selected()?.label }}</h2>
        }
        @if (standings.hasValue()) {
          <app-standings-table [category]="standings.value()" />
        } @else if (standings.error(); as err) {
          <div role="alert" class="rounded-lg border-2 border-danger bg-surface p-4">
            <p class="font-bold">{{ message(err) }}</p>
            <button type="button" class="mt-2 font-bold text-brand-text underline" (click)="standings.reload()">Tentar de novo</button>
          </div>
        } @else {
          <div aria-busy="true" class="h-40 animate-pulse rounded-lg bg-line"><span class="sr-only">Carregando…</span></div>
        }
      } @else {
        <p class="rounded-lg border border-dashed border-line-strong bg-surface p-4 text-ink-2">
          Você ainda não pontuou em nenhum campeonato. Quando uma etapa for oficializada, o ranking aparece aqui.
        </p>
      }
    } @else if (summary.error(); as err) {
      <div role="alert" class="rounded-lg border-2 border-danger bg-surface p-4">
        <p class="font-bold">{{ message(err) }}</p>
        <button type="button" class="mt-2 font-bold text-brand-text underline" (click)="summary.reload()">Tentar de novo</button>
      </div>
    } @else {
      <div aria-busy="true" class="h-40 animate-pulse rounded-lg bg-line"><span class="sr-only">Carregando…</span></div>
    }
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class PilotChampionships {
  private readonly router = inject(Router);

  readonly campeonato = input<string>();
  readonly categoria = input<string>();

  /** Uma opção por campeonato+categoria em que o piloto tem posição (vem do resumo). */
  protected readonly summary = httpResource<PilotSummaryDto>(() => PILOT_SUMMARY_URL);
  protected readonly options = computed(() =>
    (this.summary.hasValue() ? this.summary.value().championships : []).map((c) => ({
      key: `${c.championshipId}|${c.categoryId}`,
      championshipId: c.championshipId,
      categoryId: c.categoryId,
      label: `${c.championshipName} ${c.season} — ${c.categoryName}`,
    })),
  );
  /** A opção pedida na URL, se existir; senão a primeira. */
  protected readonly selected = computed(() => {
    const list = this.options();
    return list.find((o) => o.championshipId === this.campeonato() && o.categoryId === this.categoria()) ?? list[0];
  });

  protected readonly standings = httpResource<CategoryStandingsDto>(() => {
    const s = this.selected();
    return s ? pilotStandingsUrl(s.championshipId, s.categoryId) : undefined;
  });
  protected readonly message = (err: unknown) => toApiProblem(err).message;

  protected choose(key: string): void {
    const [campeonato, categoria] = key.split('|');
    void this.router.navigate([], { queryParams: { campeonato, categoria }, replaceUrl: true });
  }
}
