import { HttpErrorResponse, httpResource } from '@angular/common/http';
import { ChangeDetectionStrategy, Component, computed, inject, input, signal, viewChild } from '@angular/core';
import { FormField as SignalFormField, form, validate } from '@angular/forms/signals';
import { RouterLink } from '@angular/router';
import {
  type CategoryDayDetailDto,
  DEFAULT_TIME_ZONE,
  type EventDto,
  type LiveDayRowDto,
  type LiveRowDto,
  type OfficialRevisionDto,
  type ReviewPersonDto,
  type UndoableEventDto,
  type UnresolvedGroupDto,
} from '@mxpro/shared';
import { toApiProblem } from '../../../../core/http/api-problem';
import { formatCalendarDay, formatEventClock, formatEventDayTime } from '../../../../shared/format/date-time';
import { plural } from '../../../../shared/format/plural';
import { formatGap, formatPenalty, msToDisplay } from '../../../../shared/format/race-time';
import { Button } from '../../../../shared/ui/button/button';
import { Card } from '../../../../shared/ui/card/card';
import { ConfirmDialog } from '../../../../shared/ui/confirm-dialog/confirm-dialog';
import { Control, FormField } from '../../../../shared/ui/form-field/form-field';
import { StatusBadge } from '../../../../shared/ui/status-badge/status-badge';
import { Table } from '../../../../shared/ui/table/table';
import { ToastService } from '../../../../shared/ui/toast/toast.service';
import { positionText } from '../../../live/live.model';
import { EVENTS_URL } from '../../events/events-api';
import { stateBadge } from '../category-day-state';
import { ReasonDialog } from '../reason-dialog/reason-dialog';
import { ReopenDialog } from '../reopen-dialog/reopen-dialog';
import { type OfficialFormat, ResultsApi, categoryDayUrl } from '../results-api';
import { MAX_PENALTY_MS, PENALTY_FORMAT_MESSAGE, parsePenaltyMs } from './penalty-time';

type ReviewHeat = CategoryDayDetailDto['heats'][number];

/** Ação que abriu o diálogo de motivo (um diálogo só; o conteúdo extra muda conforme a ação). */
type PendingAction =
  | { kind: 'penalty' | 'dsq'; heatId: string; person: ReviewPersonDto }
  | { kind: 'undo'; heatId: string; person: ReviewPersonDto; events: UndoableEventDto[] }
  | { kind: 'link' | 'discard'; group: UnresolvedGroupDto };

const ACTION_COPY: Record<PendingAction['kind'], { heading: string; confirm: string }> = {
  penalty: { heading: 'Penalidade para', confirm: 'Aplicar penalidade' },
  dsq: { heading: 'Desclassificar', confirm: 'Desclassificar' },
  undo: { heading: 'Desfazer lançamento de', confirm: 'Desfazer' },
  link: { heading: 'Vincular as passagens do nº', confirm: 'Vincular' },
  discard: { heading: 'Descartar as passagens do nº', confirm: 'Descartar' },
};

const EVENT_LABEL: Record<string, string> = { LAP_PASS: 'Passagem', PENALTY: 'Penalidade', DSQ: 'Desclassificação', LINK: 'Vínculo' };

/** Linha da tabela de uma bateria, já com a inscrição (o ao vivo só traz o nº). */
interface ReviewRow {
  row: LiveRowDto;
  person: ReviewPersonDto | null;
  events: UndoableEventDto[];
}

/**
 * Revisão de uma categoria no dia (/painel/resultados/:eventId/:eventCategoryId/:day, spec §6): o
 * resultado calculado de cada bateria com as correções por piloto, as passagens não identificadas, a
 * geral do dia, os avisos depois da oficialização, o histórico de revisões, Oficializar e Reabrir.
 * Nada é recalculado aqui: posição, tempo, gap e pontos vêm prontos da API (motor de regras).
 */
@Component({
  selector: 'app-result-review',
  imports: [RouterLink, SignalFormField, Button, Card, ConfirmDialog, Control, FormField, StatusBadge, Table, ReasonDialog, ReopenDialog],
  templateUrl: './result-review.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ResultReview {
  private readonly api = inject(ResultsApi);
  private readonly toasts = inject(ToastService);

  // Parâmetros da rota (withComponentInputBinding).
  readonly eventId = input.required<string>();
  readonly eventCategoryId = input.required<string>();
  readonly day = input.required<string>();

  /** O evento só serve para o nome e o fuso (horários exibidos no fuso do evento). */
  protected readonly event = httpResource<EventDto>(() => `${EVENTS_URL}/${this.eventId()}`);
  protected readonly detail = httpResource<CategoryDayDetailDto>(() => categoryDayUrl(this.eventId(), this.eventCategoryId(), this.day()));

  protected readonly timeZone = computed(() => (this.event.hasValue() ? this.event.value().timeZone : DEFAULT_TIME_ZONE));
  protected readonly data = computed(() => (this.detail.hasValue() ? this.detail.value() : null));
  protected readonly summary = computed(() => this.data()?.summary ?? null);
  protected readonly badge = computed(() => {
    const s = this.summary();
    return s ? stateBadge(s) : null;
  });
  protected readonly dayLabel = computed(() => formatCalendarDay(this.day()));
  protected readonly isOfficial = computed(() => this.summary()?.state === 'OFFICIAL');
  protected readonly current = computed(() => (this.isOfficial() ? (this.summary()?.current ?? null) : null));

  /** Por que não dá para oficializar agora (nulo = pode). */
  protected readonly officializeBlock = computed(() => {
    const s = this.summary();
    if (!s || s.state === 'OFFICIAL') return null;
    if (s.unresolvedCount > 0) return 'Vincule ou descarte as passagens não identificadas antes de oficializar.';
    if (s.state !== 'READY') return 'Ainda há baterias desta categoria em andamento neste dia.';
    return null;
  });
  protected readonly lateEventsWarning = computed(() => {
    const n = this.summary()?.lateEventCount ?? 0;
    return n > 0 ? `${plural(n, 'evento chegou', 'eventos chegaram')} depois da oficialização` : null;
  });

  /** As baterias, cada uma só com as linhas desta categoria (bateria mista traz as outras também). */
  protected readonly heats = computed(() => {
    const d = this.data();
    if (!d) return [];
    const categoryId = d.summary.categoryId;
    return d.heats.map((h) => {
      const category = h.categories.find((c) => c.categoryId === categoryId) ?? null;
      const rows: ReviewRow[] = (category?.rows ?? []).map((row) => {
        const person = personFor(h, categoryId, row);
        const events = person ? d.events.filter((e) => e.heatId === h.heat.id && e.registrationId === person.registrationId) : [];
        return { row, person, events };
      });
      return { heat: h, category, rows };
    });
  });

  protected readonly dayHeatNames = computed(() => {
    const d = this.data();
    if (!d) return [];
    return d.day.heatIds.map((id, i) => d.heats.find((h) => h.heat.id === id)?.heat.name ?? `B${i + 1}`);
  });
  protected readonly podium = computed(() => (this.data()?.day.rows ?? []).filter((r) => r.position !== null && r.position <= 3));

  // ─── Formatação (só apresentação) ───
  protected time(ms: number | null): string {
    return ms === null ? '-' : msToDisplay(ms);
  }
  protected gap(row: LiveRowDto): string {
    if (row.status === 'DSQ') return 'DSQ';
    if (!row.gap) return '-';
    const g = row.gap;
    return formatGap(g.type === 'LEADER' ? { kind: 'leader' } : g.type === 'TIME' ? { kind: 'time', ms: g.ms } : { kind: 'laps', laps: g.laps });
  }
  protected penalty(ms: number): string {
    return ms > 0 ? formatPenalty(ms) : '-';
  }
  protected clock(ms: number): string {
    return formatEventClock(ms, this.timeZone());
  }
  protected when(ms: number): string {
    return formatEventDayTime(ms, this.timeZone());
  }
  /** Igual à página pública e ao PDF: pontos de quem foi classificado; DSQ/NC/DNS no lugar dos outros. */
  protected dayCell(cell: LiveDayRowDto['heats'][number]): string {
    if (!cell) return '-';
    return cell.status === 'CLASSIFIED' ? String(cell.points) : positionText({ position: cell.position, status: cell.status });
  }
  protected eventLabel(e: UndoableEventDto): string {
    return `${EVENT_LABEL[e.type] ?? e.type} • ${this.clock(e.at)}${e.reason ? ` • ${e.reason}` : ''}`;
  }

  // ─── Ações: um diálogo de motivo para todas ───
  /** Ação com chamada em andamento. Enquanto houver uma, todos os botões de ação ficam desabilitados. */
  protected readonly pending = signal<string | null>(null);
  protected readonly action = signal<PendingAction | null>(null);
  private readonly reasonDialog = viewChild.required(ReasonDialog);
  // Os dois só existem com o detalhe carregado (reabrir) ou fora do oficial (oficializar): viewChild opcional.
  private readonly reopenDialog = viewChild(ReopenDialog);
  private readonly officializeDialog = viewChild<ConfirmDialog>('officializeDialog');

  protected readonly actionHeading = computed(() => {
    const a = this.action();
    if (!a) return '';
    const copy = ACTION_COPY[a.kind];
    return 'person' in a ? `${copy.heading} ${a.person.raceNumber} • ${a.person.fullName}` : `${copy.heading} ${a.group.raceNumber} (${a.group.heatName})`;
  });
  protected readonly actionConfirm = computed(() => {
    const a = this.action();
    return a ? ACTION_COPY[a.kind].confirm : '';
  });

  // Penalidade: Signal Forms com validação do formato (o valor vira ms só no envio).
  private readonly penaltyModel = signal({ time: '' });
  protected readonly penaltyForm = form(this.penaltyModel, (p) => {
    validate(p.time, ({ value }) => {
      const ms = parsePenaltyMs(value());
      if (ms === null) return { kind: 'format', message: PENALTY_FORMAT_MESSAGE };
      if (ms < 1000 || ms > MAX_PENALTY_MS) return { kind: 'range', message: 'A penalidade deve ficar entre 1 s e 60 min.' };
      return undefined;
    });
  });
  /** O erro só aparece depois que algo foi digitado (campo vazio só desabilita o botão). */
  protected readonly penaltyError = computed(() =>
    this.penaltyModel().time.trim() ? (this.penaltyForm.time().errors()[0]?.message ?? null) : null,
  );

  // Vínculo: busca por nº ou nome entre as pessoas da bateria.
  protected readonly linkSearch = signal('');
  protected readonly linkChoice = signal<string | null>(null);
  protected readonly linkOptions = computed(() => {
    const a = this.action();
    if (a?.kind !== 'link') return [];
    const people = this.data()?.heats.find((h) => h.heat.id === a.group.heatId)?.people ?? [];
    const q = normalize(this.linkSearch());
    if (!q) return people;
    return people.filter((p) => p.raceNumber.startsWith(q) || normalize(p.fullName).includes(q));
  });

  // Desfazer: qual lançamento.
  protected readonly undoChoice = signal<string | null>(null);

  protected readonly extraValid = computed(() => {
    const a = this.action();
    if (a?.kind === 'penalty') return this.penaltyForm().valid();
    if (a?.kind === 'link') return this.linkOptions().some((p) => p.registrationId === this.linkChoice());
    if (a?.kind === 'undo') return a.events.some((e) => e.id === this.undoChoice());
    return true;
  });

  protected openAction(action: PendingAction): void {
    this.action.set(action);
    this.penaltyModel.set({ time: '' });
    this.penaltyForm().reset();
    this.linkSearch.set('');
    this.linkChoice.set(null);
    this.undoChoice.set(action.kind === 'undo' && action.events.length === 1 ? action.events[0]!.id : null);
    this.reasonDialog().open();
  }

  protected async confirmAction(reason: string): Promise<void> {
    const a = this.action();
    if (!a) return;
    const eventId = this.eventId();
    const done = await this.run(a.kind, () => {
      switch (a.kind) {
        case 'penalty':
          return this.api.penalty(eventId, a.heatId, { registrationId: a.person.registrationId, penaltyMs: parsePenaltyMs(this.penaltyModel().time)!, reason });
        case 'dsq':
          return this.api.dsq(eventId, a.heatId, { registrationId: a.person.registrationId, reason });
        case 'undo':
          return this.api.undo(eventId, a.heatId, { eventId: this.undoChoice()!, reason });
        case 'link':
          return this.api.link(eventId, a.group.heatId, { raceNumber: a.group.raceNumber, registrationId: this.linkChoice()!, reason });
        case 'discard':
          return this.api.discard(eventId, a.group.heatId, { raceNumber: a.group.raceNumber, reason });
      }
    });
    if (done) {
      this.reasonDialog().close();
      this.toasts.show(this.successMessage(a), { tone: 'ok' });
    }
  }

  private successMessage(a: PendingAction): string {
    switch (a.kind) {
      case 'penalty':
        return `Penalidade aplicada ao nº ${a.person.raceNumber}.`;
      case 'dsq':
        return `Nº ${a.person.raceNumber} desclassificado.`;
      case 'undo':
        return `Lançamento do nº ${a.person.raceNumber} desfeito.`;
      case 'link':
        return `Passagens do nº ${a.group.raceNumber} vinculadas.`;
      case 'discard':
        return `Passagens do nº ${a.group.raceNumber} descartadas.`;
    }
  }

  /**
   * Faz a chamada com trava: a API gera um evento novo a cada POST, então um segundo clique antes da
   * resposta gravaria a correção duas vezes. `pending` muda na hora, mas o botão só fica desabilitado
   * no próximo ciclo de tela; por isso o teste `if (this.pending())` também é necessário.
   */
  private async run<T>(key: string, call: () => Promise<T>): Promise<{ value: T } | null> {
    if (this.pending()) return null;
    this.pending.set(key);
    try {
      const value = await call();
      this.detail.reload();
      return { value };
    } catch (err) {
      this.toasts.show(toApiProblem(err).message, { tone: 'danger' });
      // 409 = o estado mudou enquanto a tela estava aberta (oficializada ou reaberta em outra aba, passagem
      // nova não identificada…): recarrega para mostrar o estado atual e os botões certos.
      if (err instanceof HttpErrorResponse && err.status === 409) this.detail.reload();
      return null;
    } finally {
      this.pending.set(null);
    }
  }

  // ─── Oficializar e reabrir ───
  protected openOfficialize(): void {
    if (this.officializeBlock() || this.pending()) return;
    this.officializeDialog()?.open();
  }

  protected async officialize(): Promise<void> {
    const done = await this.run('officialize', () => this.api.officialize(this.eventId(), this.eventCategoryId(), this.day()));
    if (done) this.toasts.show(`Resultado oficializado (revisão ${done.value.revision}).`, { tone: 'ok' });
  }

  protected openReopen(): void {
    if (this.pending()) return;
    this.reopenDialog()?.open();
  }

  /** Download em andamento: enquanto houver um, PDF e Planilha ficam desabilitados (sem baixar duas vezes). */
  protected readonly downloading = signal(false);

  protected async download(revision: OfficialRevisionDto, format: OfficialFormat): Promise<void> {
    if (this.downloading()) return;
    this.downloading.set(true);
    try {
      await this.api.downloadOfficial(this.eventId(), revision.id, format);
    } catch (err) {
      this.toasts.show(toApiProblem(err).message, { tone: 'danger' });
    } finally {
      this.downloading.set(false);
    }
  }
}

function normalize(text: string): string {
  return text
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .trim();
}

/**
 * A inscrição de uma linha. A revisão traz o `registrationId` da linha: o nº pode repetir, até na mesma
 * categoria. Sem id (resposta antiga), cai no par (categoria do catálogo, nº) só quando ele é de um piloto só.
 * Sem inscrição achada, nulo: a linha fica sem ações, para a correção nunca ir para outro piloto.
 */
function personFor(heat: ReviewHeat, categoryId: string, row: { raceNumber: string; registrationId?: string }): ReviewPersonDto | null {
  if (row.registrationId) return heat.people.find((p) => p.registrationId === row.registrationId) ?? null;
  const matches = heat.people.filter((p) => p.categoryId === categoryId && p.raceNumber === row.raceNumber);
  return matches.length === 1 ? matches[0]! : null;
}
