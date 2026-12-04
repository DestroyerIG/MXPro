import { httpResource } from '@angular/common/http';
import { ChangeDetectionStrategy, Component, computed } from '@angular/core';
import { RouterLink } from '@angular/router';
import type { PilotSummaryDto } from '@mxpro/shared';
import { toApiProblem } from '../../../core/http/api-problem';
import { formatCalendarDate } from '../../../shared/format/date-time';
import { Card } from '../../../shared/ui/card/card';
import { StatTile } from '../../../shared/ui/stat-tile/stat-tile';
import { PILOT_SUMMARY_URL } from '../pilot-api';

/** Resumo (/piloto): números do piloto, posição nos campeonatos e a próxima etapa. */
@Component({
  selector: 'app-pilot-summary',
  imports: [RouterLink, Card, StatTile],
  template: `
    @if (summary.hasValue()) {
      @let s = summary.value();
      <div class="grid grid-cols-2 gap-3">
        <ui-stat-tile label="Etapas" [value]="s.stagesRaced" />
        <ui-stat-tile label="Vitórias" [value]="s.heatWins" tone="ok" />
        <ui-stat-tile label="Pódios" [value]="s.podiums" tone="info" />
        <ui-stat-tile label="Melhor dia" [value]="bestDay()" tone="warn" />
      </div>

      <ui-card heading="Campeonatos" class="mt-4">
        @if (s.championships.length) {
          <ul class="grid gap-3">
            @for (c of s.championships; track c.championshipId + c.categoryId) {
              <li class="flex items-center justify-between gap-3">
                <span class="min-w-0">
                  <span class="block font-bold">{{ c.championshipName }} {{ c.season }} — {{ c.categoryName }}</span>
                  <span class="block text-sm text-ink-2">{{ c.position === null ? 'Sem pontos ainda' : c.position + 'º · ' + c.total + ' pts' }}</span>
                </span>
                <a
                  routerLink="/piloto/campeonatos"
                  [queryParams]="{ campeonato: c.championshipId, categoria: c.categoryId }"
                  class="shrink-0 text-sm font-bold text-brand-text underline-offset-2 hover:underline"
                >Ver ranking</a>
              </li>
            }
          </ul>
        } @else {
          <p class="text-ink-2">Você ainda não pontuou em nenhum campeonato.</p>
        }
      </ui-card>

      <ui-card heading="Próxima etapa" class="mt-4">
        @if (s.nextStage; as n) {
          <p class="font-bold">{{ n.name }}</p>
          <p class="text-sm text-ink-2">{{ date(n.startDate) }} · {{ n.venue }}, {{ n.city }}/{{ n.state }}</p>
          @if (n.registrationId) {
            <p class="mt-3">
              <span class="font-bold text-ok-strong">Inscrito</span>
              ·
              <a [routerLink]="['/minhas-inscricoes', n.registrationId]" class="font-bold text-brand-text underline-offset-2 hover:underline">Ver inscrição</a>
            </p>
          } @else if (n.registrationOpen) {
            <a
              [routerLink]="['/inscricao', n.eventId]"
              class="mt-3 inline-flex h-11 items-center rounded-md bg-brand-strong px-5 font-bold text-on-brand"
            >Inscrever-se</a>
          } @else {
            <p class="mt-3 text-sm text-ink-2">Inscrições encerradas.</p>
          }
        } @else {
          <p class="text-ink-2">Nenhuma etapa agendada.</p>
        }
      </ui-card>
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
export class PilotSummary {
  protected readonly summary = httpResource<PilotSummaryDto>(() => PILOT_SUMMARY_URL);
  protected readonly bestDay = computed(() => {
    const p = this.summary.hasValue() ? this.summary.value().bestDayPosition : null;
    return p === null ? '—' : `${p}º`;
  });
  protected readonly date = formatCalendarDate;
  protected readonly message = (err: unknown) => toApiProblem(err).message;
}
