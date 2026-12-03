import { httpResource } from '@angular/common/http';
import { ChangeDetectionStrategy, Component } from '@angular/core';
import type { PilotHistoryItemDto } from '@mxpro/shared';
import { toApiProblem } from '../../../core/http/api-problem';
import { formatCalendarDate } from '../../../shared/format/date-time';
import { PILOT_HISTORY_URL } from '../pilot-api';

/** Histórico (/piloto/historico): uma linha por prova oficializada, na ordem que a API manda. */
@Component({
  selector: 'app-pilot-history',
  template: `
    @if (history.hasValue()) {
      @if (history.value().length) {
        <ul class="grid gap-3">
          @for (h of history.value(); track h.eventId + h.categoryId + h.day) {
            <li class="rounded-lg border border-line bg-surface p-4">
              <div class="flex items-start justify-between gap-3">
                <div class="min-w-0">
                  <p class="font-bold">{{ h.eventName }}</p>
                  <p class="text-sm text-ink-2">{{ date(h.day) }} · {{ h.categoryName }}</p>
                </div>
                <p class="shrink-0 text-right">
                  <span class="block text-lg font-bold">{{ h.position === null ? '—' : h.position + 'º' }}</span>
                  <span class="block text-sm text-ink-2">{{ h.totalPoints }} pts</span>
                </p>
              </div>
              @if (h.heats.length) {
                <p class="mt-2 text-sm text-ink-2">{{ heatsLine(h) }}</p>
              }
              <a
                [href]="h.officialPdfUrl"
                target="_blank"
                rel="noopener"
                class="mt-2 inline-block text-sm font-bold text-brand-text underline-offset-2 hover:underline"
              >PDF oficial</a>
            </li>
          }
        </ul>
      } @else {
        <p class="rounded-lg border border-dashed border-line-strong bg-surface p-4 text-ink-2">
          Seus resultados aparecem aqui depois que a prova for oficializada.
        </p>
      }
    } @else if (history.error(); as err) {
      <div role="alert" class="rounded-lg border-2 border-danger bg-surface p-4">
        <p class="font-bold">{{ message(err) }}</p>
        <button type="button" class="mt-2 font-bold text-brand-text underline" (click)="history.reload()">Tentar de novo</button>
      </div>
    } @else {
      <div aria-busy="true" class="h-40 animate-pulse rounded-lg bg-line"><span class="sr-only">Carregando…</span></div>
    }
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class PilotHistory {
  protected readonly history = httpResource<PilotHistoryItemDto[]>(() => PILOT_HISTORY_URL);
  protected readonly date = formatCalendarDate;
  protected readonly message = (err: unknown) => toApiProblem(err).message;

  /** "Bateria 1 2º · 22 pts  ·  Bateria 2 1º · 25 pts" */
  protected heatsLine(h: PilotHistoryItemDto): string {
    return h.heats.map((b) => `${b.name} ${b.position === null ? '—' : b.position + 'º'} · ${b.points} pts`).join('  ·  ');
  }
}
