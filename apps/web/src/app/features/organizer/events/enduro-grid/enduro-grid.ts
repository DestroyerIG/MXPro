import { HttpErrorResponse, httpResource } from '@angular/common/http';
import { ChangeDetectionStrategy, Component, computed, inject, input, linkedSignal, signal, viewChild } from '@angular/core';
import { FormField as SignalFormField, form, pattern, required, submit, validate } from '@angular/forms/signals';
import { Router, RouterLink } from '@angular/router';
import {
  ENDURO_GRID_DEFAULTS,
  ENDURO_GRID_METHODS,
  ENDURO_GRID_METHOD_LABELS,
  type EnduroGridMethod,
  type EnduroStartGridDto,
  type EnduroStartMissingDto,
  type EnduroStartPositionDto,
} from '@mxpro/shared';
import { toApiProblem } from '../../../../core/http/api-problem';
import { formatCalendarDay, formatEventClock, formatEventDay, formatEventTime } from '../../../../shared/format/date-time';
import { plural } from '../../../../shared/format/plural';
import { Button } from '../../../../shared/ui/button/button';
import { ConfirmDialog } from '../../../../shared/ui/confirm-dialog/confirm-dialog';
import { Control, FormField } from '../../../../shared/ui/form-field/form-field';
import { StatusBadge, type StatusTone } from '../../../../shared/ui/status-badge/status-badge';
import { Table } from '../../../../shared/ui/table/table';
import { type TabItem, Tabs } from '../../../../shared/ui/tabs/tabs';
import { ToastService } from '../../../../shared/ui/toast/toast.service';
import { EventsApi, enduroStartGridUrl } from '../events-api';

/** Campos do formulário como texto digitado; viram número só no envio. */
interface GridFormModel {
  method: EnduroGridMethod;
  firstStart: string;
  intervalSeconds: string;
  ridersPerSlot: string;
}

/** Padrões: os da última geração da categoria/dia; sem nenhuma, os padrões do produto. */
function formDefaults(grid: EnduroStartGridDto | undefined): GridFormModel {
  const src = grid?.generated ?? ENDURO_GRID_DEFAULTS;
  return {
    method: src.method,
    firstStart: src.firstStart,
    intervalSeconds: String(src.intervalSeconds),
    ridersPerSlot: String(src.ridersPerSlot),
  };
}

/** Aviso ao lado do piloto: a vistoria é conferida na largada (todos os confirmados entram no grid). */
function inspectionNote(p: EnduroStartPositionDto): { label: string; tone: StatusTone } | null {
  if (!p.active) return { label: 'Saiu da categoria', tone: 'idle' };
  if (p.inspectionStatus === 'PENDING') return { label: 'Sem vistoria', tone: 'warn' };
  if (p.inspectionStatus === 'REJECTED') return { label: 'Vistoria reprovada', tone: 'danger' };
  return null;
}

/**
 * Formatador do horário de largada com uma precisão só para o grid inteiro: "10:42" em todas as linhas, ou
 * "10:42:00", "10:42:30"… quando algum horário tem segundos (intervalo que não é múltiplo de 60 s). Tabela,
 * confirmação e aviso usam o mesmo, então mostram o mesmo texto para o mesmo horário.
 */
function startTimeFormat(g: EnduroStartGridDto): (iso: string) => string {
  const instants = [...g.positions.map((p) => p.startAt), ...(g.nextStartAt ? [g.nextStartAt] : [])];
  const withSeconds = (g.generated !== null && g.generated.intervalSeconds % 60 !== 0) || instants.some((iso) => Date.parse(iso) % 60_000 !== 0);
  return withSeconds ? (iso) => formatEventClock(iso, g.timeZone) : (iso) => formatEventTime(iso, g.timeZone);
}

/**
 * Grid de largada do Enduro (/painel/eventos/:id/enduro/:eventCategoryId/:day/grid).
 * O Enduro não tem bateria: a ordem e o horário de largada de cada piloto são por categoria e dia.
 * A ordem e os horários são calculados na API (motor de regras); aqui só se escolhem os parâmetros.
 */
@Component({
  selector: 'app-enduro-grid',
  imports: [RouterLink, SignalFormField, FormField, Control, Button, ConfirmDialog, StatusBadge, Table, Tabs],
  templateUrl: './enduro-grid.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class EnduroGrid {
  private readonly api = inject(EventsApi);
  private readonly router = inject(Router);
  private readonly toasts = inject(ToastService);

  // Parâmetros da rota chegam como inputs (withComponentInputBinding).
  readonly id = input.required<string>();
  readonly eventCategoryId = input.required<string>();
  readonly day = input.required<string>();

  /** httpResource refaz o GET sozinho quando o dia (ou qualquer parâmetro da URL) muda. */
  protected readonly grid = httpResource<EnduroStartGridDto>(() => enduroStartGridUrl(this.id(), this.eventCategoryId(), this.day()));
  private readonly regenerateDialog = viewChild.required<ConfirmDialog>('regenerateDialog');
  private readonly appendDialog = viewChild.required<ConfirmDialog>('appendDialog');

  /**
   * linkedSignal: signal gravável que se recalcula quando a "fonte" muda (aqui, o grid carregado).
   * Assim o formulário já abre com os valores da última geração, mas continua editável pelo usuário.
   * Alternativa: um `effect` que copia os valores; o linkedSignal evita o efeito colateral explícito.
   */
  protected readonly model = linkedSignal<EnduroStartGridDto | undefined, GridFormModel>({
    source: () => (this.grid.hasValue() ? this.grid.value() : undefined),
    computation: (g) => formDefaults(g),
  });
  protected readonly gridForm = form(this.model, (p) => {
    required(p.firstStart, { message: 'Informe o horário da primeira largada.' });
    pattern(p.firstStart, /^([01]\d|2[0-3]):[0-5]\d$/, { message: 'Horário inválido. Use HH:mm (ex.: 08:00).' });
    required(p.intervalSeconds, { message: 'Informe o intervalo em segundos.' });
    validate(p.intervalSeconds, ({ value }) => {
      const n = Number(value());
      return /^\d+$/.test(value()) && n >= 30 && n <= 3600 && n % 30 === 0
        ? undefined
        : { kind: 'interval', message: 'Use de 30 a 3600 segundos, em múltiplos de 30.' };
    });
    required(p.ridersPerSlot, { message: 'Informe quantos pilotos largam por horário.' });
    pattern(p.ridersPerSlot, /^([1-9]|10)$/, { message: 'Use de 1 a 10 pilotos por horário.' });
  });

  protected readonly methods = ENDURO_GRID_METHODS.map((id) => ({ id, label: ENDURO_GRID_METHOD_LABELS[id] }));
  protected readonly intervalSuggestions = [30, 60, 120];

  /**
   * Dias do evento. linkedSignal com `previous`: quando o novo dia ainda carrega (sem valor), mantém os
   * dias já conhecidos. Assim as abas não são desmontadas na troca (o foco do teclado fica nelas) e
   * continuam na tela se o GET do novo dia falhar, permitindo voltar ao dia anterior.
   */
  private readonly knownDays = linkedSignal<string[] | undefined, string[]>({
    source: () => (this.grid.hasValue() ? this.grid.value().days : undefined),
    computation: (days, previous) => days ?? previous?.value ?? [],
  });
  protected readonly dayTabs = computed<TabItem[]>(() => {
    const days = this.knownDays();
    return days.length > 1 ? days.map((d) => ({ id: d, label: formatCalendarDay(d) })) : [];
  });

  protected readonly view = computed(() => {
    if (!this.grid.hasValue()) return null;
    const g = this.grid.value();
    const tz = g.timeZone;
    const generated = g.generated
      ? {
          ...g.generated,
          methodLabel: ENDURO_GRID_METHOD_LABELS[g.generated.method],
          at: `${formatEventDay(g.generated.generatedAt, tz).toLowerCase()} às ${formatEventTime(g.generated.generatedAt, tz)}`,
        }
      : null;
    const startTime = startTimeFormat(g);
    return {
      ...g,
      dayLabel: formatCalendarDay(g.day),
      confirmedLabel: plural(g.confirmedCount, 'inscrito confirmado', 'inscritos confirmados'),
      generated,
      // O horário vem em UTC (ISO); a tela mostra no fuso do evento, com a mesma precisão da confirmação.
      positions: g.positions.map((p) => ({ ...p, time: startTime(p.startAt), note: inspectionNote(p) })),
      pendingInspection: g.positions.filter((p) => p.active && p.inspectionStatus !== 'APPROVED').length,
    };
  });

  /** Piloto escolhido em "Incluir no fim do grid", esperando a confirmação. */
  protected readonly appendTarget = signal<EnduroStartMissingDto | null>(null);
  /** Horário que ele vai receber: calculado pela API (`nextStartAt`), com a mesma regra do grid. */
  protected readonly appendTime = computed(() => {
    const g = this.grid.hasValue() ? this.grid.value() : null;
    return g?.nextStartAt ? startTimeFormat(g)(g.nextStartAt) : null;
  });

  protected readonly busy = signal(false);
  protected readonly downloading = signal(false);
  protected readonly error = signal<string | null>(null);

  protected fieldError(name: keyof GridFormModel): string | null {
    const state = this.gridForm[name]();
    return state.touched() ? (state.errors()[0]?.message ?? null) : null;
  }

  protected setInterval(seconds: number): void {
    this.model.update((m) => ({ ...m, intervalSeconds: String(seconds) }));
  }

  protected selectDay(day: string): void {
    void this.router.navigate(['/painel/eventos', this.id(), 'enduro', this.eventCategoryId(), day, 'grid']);
  }

  /** Já existe grid: confirma antes de substituir. */
  protected onSubmit(event: Event): void {
    event.preventDefault();
    this.error.set(null);
    // submit() marca os campos como tocados e só chama a função se o formulário for válido.
    void submit(this.gridForm, async () => {
      if (this.grid.hasValue() && this.grid.value().generated) this.regenerateDialog().open();
      else await this.generate();
      return undefined;
    });
  }

  protected async generate(): Promise<void> {
    this.busy.set(true);
    this.error.set(null);
    const m = this.model();
    const day = this.day();
    try {
      const grid = await this.api.generateEnduroGrid(this.id(), this.eventCategoryId(), day, {
        method: m.method,
        firstStart: m.firstStart,
        intervalSeconds: Number(m.intervalSeconds),
        ridersPerSlot: Number(m.ridersPerSlot),
      });
      // O usuário pode ter trocado de dia enquanto o POST estava no ar: essa resposta é do dia antigo.
      if (this.day() !== day) return;
      this.grid.set(grid);
      this.toasts.show(`Grid gerado com ${plural(grid.positions.length, 'piloto', 'pilotos')}.`, { tone: 'ok' });
    } catch (err) {
      this.error.set(toApiProblem(err).message);
    } finally {
      this.busy.set(false);
    }
  }

  protected askAppend(pilot: EnduroStartMissingDto): void {
    this.appendTarget.set(pilot);
    this.appendDialog().open();
  }

  protected async append(): Promise<void> {
    const pilot = this.appendTarget();
    if (!pilot || this.busy()) return;
    this.busy.set(true);
    const day = this.day();
    try {
      const grid = await this.api.appendToEnduroGrid(this.id(), this.eventCategoryId(), day, { registrationId: pilot.registrationId });
      if (this.day() !== day) return;
      this.grid.set(grid);
      // O horário do aviso é o que a API gravou (linha do piloto na resposta), não a prévia da confirmação.
      const saved = grid.positions.find((p) => p.registrationId === pilot.registrationId);
      const at = saved ? `, larga às ${startTimeFormat(grid)(saved.startAt)}` : '';
      this.toasts.show(`#${pilot.raceNumber} ${pilot.pilotName} incluído no fim do grid${at}.`, { tone: 'ok' });
    } catch (err) {
      this.toasts.show(toApiProblem(err).message, { tone: 'danger' });
      // 409: outra pessoa mexeu no grid antes (já incluiu este piloto, oficializou o dia…). Recarrega para a
      // lista "fora do grid" e os botões refletirem o estado de agora.
      if (err instanceof HttpErrorResponse && err.status === 409 && this.day() === day) this.grid.reload();
    } finally {
      this.busy.set(false);
    }
  }

  protected async downloadPdf(): Promise<void> {
    if (this.downloading()) return;
    this.downloading.set(true);
    try {
      await this.api.downloadEnduroGridPdf(this.id(), this.eventCategoryId(), this.day());
    } catch (err) {
      this.toasts.show(toApiProblem(err).message, { tone: 'danger' });
    } finally {
      this.downloading.set(false);
    }
  }
}
