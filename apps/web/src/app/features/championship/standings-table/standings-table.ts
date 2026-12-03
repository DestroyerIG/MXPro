import { ChangeDetectionStrategy, Component, input } from '@angular/core';
import type { CategoryStandingsDto, StandingsRowDto } from '@mxpro/shared';
import { Table } from '../../../shared/ui/table/table';

/**
 * Tabela do ranking de uma categoria (colunas de etapa, descarte entre parênteses, legenda).
 * Componente "de apresentação": só recebe dados por `input()` e desenha. O painel do organizador e a área
 * do piloto usam o mesmo, então os dois mostram exatamente a mesma coisa (a linha `isMe` ganha destaque).
 */
@Component({
  selector: 'app-standings-table',
  imports: [Table],
  template: `
    <div class="overflow-x-auto rounded-md">
      <table uiTable>
        <thead>
          <tr>
            <th scope="col" class="num">Pos.</th>
            <th scope="col" class="num">Nº</th>
            <th scope="col">Piloto</th>
            <th scope="col">Equipe</th>
            @for (s of category().stages; track s.stageNumber) {
              <th scope="col" class="num" [attr.title]="s.eventName">Et. {{ s.stageNumber }}</th>
            }
            <th scope="col" class="num">Total</th>
          </tr>
        </thead>
        <tbody>
          @for (r of category().rows; track r.pilotId ?? r.raceNumber) {
            <tr [class.is-me]="r.isMe" [attr.aria-current]="r.isMe ? 'true' : null">
              <td class="num font-bold">{{ r.position }}</td>
              <td class="num font-bold">{{ r.raceNumber }}</td>
              <td>{{ r.name }}@if (r.isMe) { <span class="ml-1 text-xs font-bold text-brand-text">(você)</span> }</td>
              <td>{{ r.team ?? '—' }}</td>
              @for (s of category().stages; track s.stageNumber) {
                <td class="num">{{ cell(r, s.stageNumber, s.held) }}</td>
              }
              <td class="num font-bold">{{ r.total }}</td>
            </tr>
          } @empty {
            <tr>
              <td [attr.colspan]="category().stages.length + 5" class="text-ink-2">Nenhum piloto pontuou nesta categoria ainda.</td>
            </tr>
          }
        </tbody>
      </table>
    </div>
    <p class="mt-2 text-xs text-ink-2">( ) = etapa descartada · – = etapa ainda não realizada</p>
  `,
  styles: `
    /* A classe do destaque fica aqui; o fundo vem do token de cor da marca. */
    tr.is-me > td {
      background: var(--color-brand-soft);
    }
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class StandingsTable {
  readonly category = input.required<CategoryStandingsDto>();

  /** Pontos de uma etapa na linha: "–" se a etapa não foi realizada na categoria, "(22)" se foi descartada. */
  protected cell(row: StandingsRowDto, stageNumber: number, held: boolean): string {
    if (!held) return '–';
    const c = row.stages.find((s) => s.stageNumber === stageNumber);
    if (!c) return '–';
    return c.discarded ? `(${c.points})` : String(c.points);
  }
}
