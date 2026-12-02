import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';
import type { LiveRowDto } from '@mxpro/shared';
import { msToDisplay } from '../../../shared/format/race-time';
import { Table } from '../../../shared/ui/table/table';
import { gapText, positionText } from '../live.model';

/**
 * Tabela de classificação de uma categoria (POS / Nº / PILOTO / VOLTAS / MELHOR / DIF.).
 * Só exibe: posição, voltas e diferença chegam prontas do servidor (motor de regras).
 *
 * `input()`: entrada do componente como signal. O pai escreve `[rows]="..."` e, quando o valor muda,
 * o `computed` abaixo recalcula o texto das células sozinho (sem ngOnChanges).
 */
@Component({
  selector: 'app-live-table',
  imports: [Table],
  templateUrl: './live-table.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class LiveTable {
  readonly rows = input.required<readonly LiveRowDto[]>();
  /** Versão menor (baterias encerradas, recolhidas): letra e espaçamento reduzidos. */
  readonly compact = input(false);

  protected readonly view = computed(() =>
    this.rows().map((r) => ({
      ...r,
      pos: positionText(r),
      best: r.bestLapMs === null ? '-' : msToDisplay(r.bestLapMs),
      gapText: gapText(r.gap),
    })),
  );
}
