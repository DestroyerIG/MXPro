import { httpResource } from '@angular/common/http';
import { ChangeDetectionStrategy, Component, computed, inject, input, signal, viewChild } from '@angular/core';
import { RouterLink } from '@angular/router';
import { START_LABELS } from '@mxpro/rules-engine';
import { type GridPositionDto, type HeatGridDto, HEAT_STATUS_LABELS } from '@mxpro/shared';
import { toApiProblem } from '../../../../core/http/api-problem';
import { formatEventDay, formatEventTime } from '../../../../shared/format/date-time';
import { plural } from '../../../../shared/format/plural';
import { Button } from '../../../../shared/ui/button/button';
import { ConfirmDialog } from '../../../../shared/ui/confirm-dialog/confirm-dialog';
import { StatusBadge, type StatusTone } from '../../../../shared/ui/status-badge/status-badge';
import { ToastService } from '../../../../shared/ui/toast/toast.service';
import { EventsApi, heatGridUrl } from '../events-api';

/** Aviso ao lado do piloto: a vistoria é conferida na largada (todos os pagos entram no grid). */
function inspectionNote(p: GridPositionDto): { label: string; tone: StatusTone } | null {
  if (!p.active) return { label: 'Saiu da bateria', tone: 'idle' };
  if (p.inspectionStatus === 'PENDING') return { label: 'Sem vistoria', tone: 'warn' };
  if (p.inspectionStatus === 'REJECTED') return { label: 'Vistoria reprovada', tone: 'danger' };
  return null;
}

/**
 * Grid de largada de uma bateria (/painel/eventos/:id/baterias/:heatId/grid).
 * Entram todos os inscritos pagos das categorias da bateria; a ordem segue a regra de largada
 * (sorteio com semente gravada, ou ordem de inscrição), calculada pelo motor de regras na API.
 */
@Component({
  selector: 'app-heat-grid',
  imports: [RouterLink, Button, ConfirmDialog, StatusBadge],
  templateUrl: './heat-grid.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class HeatGrid {
  private readonly api = inject(EventsApi);
  private readonly toasts = inject(ToastService);

  /** :id (evento) e :heatId da rota. */
  readonly id = input.required<string>();
  readonly heatId = input.required<string>();

  protected readonly grid = httpResource<HeatGridDto>(() => heatGridUrl(this.id(), this.heatId()));
  private readonly regenerateDialog = viewChild.required<ConfirmDialog>('regenerateDialog');

  protected readonly view = computed(() => {
    if (!this.grid.hasValue()) return null;
    const g = this.grid.value();
    const when = g.heat.scheduledAt
      ? `${formatEventDay(g.heat.scheduledAt, g.timeZone)} às ${formatEventTime(g.heat.scheduledAt, g.timeZone)}`
      : 'Horário a definir';
    const generated = g.generated
      ? {
          ...g.generated,
          label: START_LABELS[g.generated.method],
          at: `${formatEventDay(g.generated.generatedAt, g.timeZone).toLowerCase()} às ${formatEventTime(g.generated.generatedAt, g.timeZone)}`,
        }
      : null;
    return {
      ...g,
      title: `${g.heat.categoryNames.join(' + ')} - ${g.heat.name}`,
      when,
      heatStatus: HEAT_STATUS_LABELS[g.heat.status],
      methodLabel: g.method ? START_LABELS[g.method] : null,
      generated,
      paidLabel: plural(g.paidCount, 'piloto pago', 'pilotos pagos'),
      positions: g.positions.map((p) => ({ ...p, note: inspectionNote(p) })),
      pendingInspection: g.positions.filter((p) => p.active && p.inspectionStatus !== 'APPROVED').length,
    };
  });

  protected readonly busy = signal(false);
  protected readonly error = signal<string | null>(null);

  /** Já existe grid: confirma antes de trocar (um sorteio novo muda a ordem). */
  protected requestGenerate(): void {
    if (this.grid.hasValue() && this.grid.value().generated) this.regenerateDialog().open();
    else void this.generate();
  }

  protected async generate(): Promise<void> {
    this.busy.set(true);
    this.error.set(null);
    try {
      const grid = await this.api.generateGrid(this.id(), this.heatId());
      this.grid.set(grid);
      this.toasts.show(`Grid gerado com ${plural(grid.positions.length, 'piloto', 'pilotos')}.`, { tone: 'ok' });
    } catch (err) {
      this.error.set(toApiProblem(err).message);
    } finally {
      this.busy.set(false);
    }
  }
}
