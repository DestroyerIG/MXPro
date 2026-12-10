import { httpResource } from '@angular/common/http';
import { ChangeDetectionStrategy, Component, type ElementRef, computed, inject, input, signal, viewChild } from '@angular/core';
import { FormField as SignalFormField, form, submit, validate } from '@angular/forms/signals';
import { Router } from '@angular/router';
import { type EventDto, type InspectionStatus, RACE_NUMBER_PATTERN, type StaffRegistrationDto, formatWhatsapp } from '@mxpro/shared';
import { SessionService } from '../../../core/auth/session.service';
import { toApiProblem } from '../../../core/http/api-problem';
import { formatDateRange } from '../../../shared/format/date-time';
import { plural } from '../../../shared/format/plural';
import { Button } from '../../../shared/ui/button/button';
import { Control, FormField } from '../../../shared/ui/form-field/form-field';
import { StatusBadge } from '../../../shared/ui/status-badge/status-badge';
import { Table } from '../../../shared/ui/table/table';
import { ToastService } from '../../../shared/ui/toast/toast.service';
import { pickDefaultEvent, todayInDefaultZone } from '../event-dashboard/event-dashboard.service';
import { EVENT_STATUS } from '../events/event-status';
import { EVENTS_URL } from '../events/events-api';
import {
  QUICK_FILTERS,
  type QuickFilter,
  balanceBadge,
  filterRegistrations,
  inspectionBadge,
  paymentBadge,
  totals,
} from './registrations-filter';
import { ChangeCategoryDialog } from './change-category-dialog/change-category-dialog';
import { ConfirmPaymentDialog } from './confirm-payment-dialog/confirm-payment-dialog';
import { DifferenceDialog } from './difference-dialog/difference-dialog';
import { ManualRegistrationDialog } from './manual-registration-dialog/manual-registration-dialog';
import { StaffRegistrationsApi, eventRegistrationsUrl } from './staff-registrations-api';

interface NumberFormModel {
  raceNumber: string;
  reason: string;
}

const fail = (message: string) => ({ kind: 'race-number', message });

/**
 * Inscritos - Check-in e vistoria (/painel/inscricoes), PDF página 5.
 * Secretaria e organizador: filtros por categoria e situação, busca por nome ou número, vistoria
 * e troca do nº de largada (com motivo, que fica na auditoria).
 */
@Component({
  selector: 'app-registrations-page',
  imports: [SignalFormField, FormField, Control, Button, StatusBadge, Table, ManualRegistrationDialog, ConfirmPaymentDialog, ChangeCategoryDialog, DifferenceDialog],
  templateUrl: './registrations-page.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class RegistrationsPage {
  private readonly api = inject(StaffRegistrationsApi);
  private readonly router = inject(Router);
  private readonly toasts = inject(ToastService);
  private readonly session = inject(SessionService);
  /** WhatsApp da inscrição como a equipe lê: (83) 99999-0000. */
  protected readonly phone = formatWhatsapp;

  /** `?evento=<id>` (o mesmo seletor do painel). */
  readonly evento = input<string>();

  protected readonly events = httpResource<{ events: EventDto[] }>(() => EVENTS_URL);
  protected readonly eventList = computed(() => (this.events.hasValue() ? this.events.value().events : []));
  protected readonly selectedId = computed(() => this.evento() ?? pickDefaultEvent(this.eventList(), todayInDefaultZone())?.id);
  protected readonly selectedEvent = computed(() => this.eventList().find((e) => e.id === this.selectedId()) ?? null);

  protected readonly list = httpResource<{ registrations: StaffRegistrationDto[] }>(() => {
    const id = this.selectedId();
    return id ? eventRegistrationsUrl(id) : undefined;
  });
  private readonly all = computed(() => (this.list.hasValue() ? this.list.value().registrations : []));

  /** Evento encerrado ou cancelado: só consulta. */
  protected readonly editable = computed(() => {
    const role = this.session.user()?.role;
    const status = this.selectedEvent()?.status;
    return (role === 'ORGANIZER' || role === 'SECRETARY') && status !== 'CANCELED' && status !== 'FINISHED';
  });
  /** Troca de categoria, Pix da diferença e devolução são só do organizador (a API confere de novo). */
  protected readonly isOrganizer = computed(() => this.session.user()?.role === 'ORGANIZER');

  // ─── Filtros (estado local da tela) ───
  protected readonly categoryId = signal('');
  protected readonly quick = signal<QuickFilter>('all');
  protected readonly search = signal('');

  protected readonly categories = computed(() => {
    const seen = new Map<string, string>();
    for (const r of this.all()) seen.set(r.category.id, r.category.name);
    return [...seen].map(([id, name]) => ({ id, name })).sort((a, b) => a.name.localeCompare(b.name, 'pt-BR', { numeric: true }));
  });
  protected readonly totals = computed(() => totals(this.all()));
  /** "Pago sem vaga" e "Vencidas" só aparecem como atalho quando existe algum caso (ou se estiverem escolhidos). */
  protected readonly quickFilters = computed(() =>
    QUICK_FILTERS.filter((q) => {
      if (q.id === this.quick()) return true;
      if (q.id === 'paid-no-slot') return this.totals().paidNoSlot > 0;
      if (q.id === 'expired') return this.totals().expired > 0;
      return true;
    }),
  );
  /** Número ao lado do rótulo dos atalhos de exceção. */
  protected quickCount(id: QuickFilter): number | null {
    return id === 'paid-no-slot' ? this.totals().paidNoSlot : id === 'expired' ? this.totals().expired : null;
  }

  protected readonly rows = computed(() =>
    filterRegistrations(this.all(), { categoryId: this.categoryId(), quick: this.quick(), search: this.search() }).map((r) => ({
      ...r,
      payment: paymentBadge(r),
      inspection: inspectionBadge(r),
      balance: balanceBadge(r),
    })),
  );
  protected readonly footer = computed(() => {
    const t = this.totals();
    return [
      plural(t.registered, 'inscrito', 'inscritos'),
      plural(t.paid, 'pago', 'pagos'),
      plural(t.inspected, 'vistoria aprovada', 'vistorias aprovadas'),
    ].join(' • ');
  });

  protected readonly busyId = signal<string | null>(null);
  protected readonly error = signal<string | null>(null);

  protected selectEvent(id: string): void {
    this.categoryId.set('');
    void this.router.navigate([], { queryParams: { evento: id }, replaceUrl: true });
  }

  protected eventLabel(e: EventDto): string {
    return `${e.name} (${formatDateRange(e.startDate, e.endDate)})${e.status === 'PUBLISHED' ? '' : ` - ${EVENT_STATUS[e.status].label}`}`;
  }

  /** Troca uma linha da lista pela versão que a API devolveu (sem recarregar tudo). */
  private replaceRow(updated: StaffRegistrationDto): void {
    if (!this.list.hasValue()) return;
    this.list.set({ registrations: this.list.value().registrations.map((r) => (r.id === updated.id ? updated : r)) });
  }

  protected async setInspection(row: StaffRegistrationDto, status: InspectionStatus): Promise<void> {
    const eventId = this.selectedId();
    if (!eventId) return;
    this.busyId.set(row.id);
    this.error.set(null);
    try {
      const updated = await this.api.setInspection(eventId, row.id, status);
      this.replaceRow(updated);
      const done = { APPROVED: 'aprovada', REJECTED: 'reprovada', PENDING: 'voltou para pendente' }[status];
      this.toasts.show(`Vistoria do nº ${row.raceNumber} (${row.pilot.name}) ${done}.`, { tone: status === 'REJECTED' ? 'warn' : 'ok' });
    } catch (err) {
      this.error.set(toApiProblem(err).message);
    } finally {
      this.busyId.set(null);
    }
  }

  // ─── Nova inscrição manual (diálogo próprio) ───
  private readonly manualDialog = viewChild.required(ManualRegistrationDialog);

  protected openManualDialog(): void {
    this.manualDialog().open();
  }

  protected onManualCreated(): void {
    this.toasts.show('Inscrição confirmada.', { tone: 'ok' });
    this.list.reload();
  }

  // ─── Baixa manual de pagamento (diálogo próprio) ───
  private readonly paymentDialog = viewChild.required(ConfirmPaymentDialog);

  /** Só quem ainda não pagou pelo sistema: aguardando pagamento ou vencida (inclui "pago sem vaga"). */
  protected canConfirmPayment(row: StaffRegistrationDto): boolean {
    return row.status === 'PENDING_PAYMENT' || row.status === 'EXPIRED';
  }

  protected openPaymentDialog(row: StaffRegistrationDto): void {
    this.paymentDialog().open(row);
  }

  protected onPaymentConfirmed(): void {
    this.toasts.show('Pagamento confirmado', { tone: 'ok' });
    this.error.set(null);
    // O diálogo fechou: leva o foco para a busca (o botão da linha some quando a lista recarrega).
    document.getElementById('registrations-search')?.focus();
    // Recarrega: a vaga, os totais e o filtro "Vencidas" mudam junto com a linha.
    this.list.reload();
  }

  // ─── Troca de categoria e diferença de valor (diálogos próprios) ───
  private readonly categoryDialog = viewChild.required(ChangeCategoryDialog);
  private readonly differenceDialog = viewChild.required(DifferenceDialog);

  protected openCategoryDialog(row: StaffRegistrationDto): void {
    this.categoryDialog().open(row);
  }

  protected onCategoryChanged(updated: StaffRegistrationDto): void {
    const balance = updated.balanceCents ?? 0;
    const money = balance > 0 ? ' Falta cobrar a diferença.' : balance < 0 ? ' Há diferença a devolver.' : '';
    this.toasts.show(`${updated.pilot.name} agora está em ${updated.category.name}.${money}`, { tone: balance === 0 ? 'ok' : 'warn' });
    this.error.set(null);
    // Recarrega: totais, filtro de categoria e a vaga das duas categorias mudam.
    this.list.reload();
    // Diferença a cobrar ou devolver: já abre o diálogo dela (o organizador costuma resolver na hora).
    if (balance !== 0) this.differenceDialog().open(updated);
  }

  protected openDifferenceDialog(row: StaffRegistrationDto): void {
    this.differenceDialog().open(row);
  }

  protected onDifferenceUpdated(updated: StaffRegistrationDto): void {
    this.replaceRow(updated);
    if ((updated.balanceCents ?? 0) === 0) this.toasts.show(`Diferença de ${updated.pilot.name} resolvida.`, { tone: 'ok' });
  }

  // ─── Troca do nº de largada (diálogo) ───
  private readonly numberDialog = viewChild.required<ElementRef<HTMLDialogElement>>('numberDialog');
  protected readonly editing = signal<StaffRegistrationDto | null>(null);
  protected readonly numberModel = signal<NumberFormModel>({ raceNumber: '', reason: '' });
  protected readonly numberForm = form(this.numberModel, (p) => {
    validate(p.raceNumber, ({ value }) => (RACE_NUMBER_PATTERN.test(value().trim()) ? undefined : fail('Use de 1 a 3 dígitos (ex.: 27 ou 05).')));
    validate(p.raceNumber, ({ value }) =>
      value().trim() === this.editing()?.raceNumber ? fail('Este já é o número da inscrição.') : undefined,
    );
    validate(p.reason, ({ value }) => (value().trim().length >= 5 ? undefined : fail('Informe o motivo da troca (ao menos 5 caracteres).')));
  });
  protected readonly numberError = signal<string | null>(null);
  private readonly numberServerError = signal<{ raceNumber: string; message: string } | null>(null);

  protected numberFieldError(name: keyof NumberFormModel): string | null {
    const server = this.numberServerError();
    if (name === 'raceNumber' && server && server.raceNumber === this.numberModel().raceNumber) return server.message;
    const state = this.numberForm[name]();
    return state.touched() ? (state.errors()[0]?.message ?? null) : null;
  }

  protected openNumberDialog(row: StaffRegistrationDto): void {
    this.editing.set(row);
    this.numberModel.set({ raceNumber: row.raceNumber, reason: '' });
    this.numberForm().reset();
    this.numberError.set(null);
    this.numberServerError.set(null);
    this.numberDialog().nativeElement.showModal();
  }

  protected closeNumberDialog(): void {
    this.numberDialog().nativeElement.close();
    this.editing.set(null);
  }

  protected saveNumber(event: Event): void {
    event.preventDefault();
    const row = this.editing();
    const eventId = this.selectedId();
    if (!row || !eventId) return;
    void submit(this.numberForm, async () => {
      const m = this.numberModel();
      this.numberError.set(null);
      this.busyId.set(row.id);
      try {
        const updated = await this.api.changeRaceNumber(eventId, row.id, { raceNumber: m.raceNumber.trim(), reason: m.reason.trim() });
        this.replaceRow(updated);
        this.closeNumberDialog();
        this.toasts.show(`${row.pilot.name}: nº ${row.raceNumber} trocado para ${updated.raceNumber}.`, { tone: 'ok' });
      } catch (err) {
        const problem = toApiProblem(err);
        const fieldMessage = problem.fields['raceNumber'];
        if (fieldMessage) this.numberServerError.set({ raceNumber: m.raceNumber, message: fieldMessage });
        else this.numberError.set(problem.fields['reason'] ?? problem.message);
      } finally {
        this.busyId.set(null);
      }
      return undefined;
    });
  }
}
