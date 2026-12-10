import { HttpErrorResponse, httpResource } from '@angular/common/http';
import { ChangeDetectionStrategy, Component, type ElementRef, computed, inject, input, output, signal, viewChild } from '@angular/core';
import { toObservable, toSignal } from '@angular/core/rxjs-interop';
import { FormField as SignalFormField, form, submit, validate } from '@angular/forms/signals';
import {
  type EventCategoryDto,
  type PilotSearchItemDto,
  RACE_NUMBER_PATTERN,
  type StaffRegistrationDto,
  WHATSAPP_MESSAGE,
  normalizeWhatsapp,
} from '@mxpro/shared';
import { debounceTime, map } from 'rxjs';
import { apiErrorCode, toApiProblem } from '../../../../core/http/api-problem';
import { Button } from '../../../../shared/ui/button/button';
import { Control, FormField } from '../../../../shared/ui/form-field/form-field';
import { eventCategoriesUrl } from '../../events/events-api';
import { PILOTS_URL, StaffRegistrationsApi } from '../staff-registrations-api';

interface ManualFormModel {
  /** Texto da busca de piloto. */
  query: string;
  /** Piloto novo. */
  name: string;
  email: string;
  categoryId: string;
  raceNumber: string;
  bike: string;
  team: string;
  /** Opcional no balcão; a organização avisa por ele de diferença de valor. */
  whatsapp: string;
  paperConsent: boolean;
}

const EMPTY: ManualFormModel = { query: '', name: '', email: '', categoryId: '', raceNumber: '', bike: '', team: '', whatsapp: '', paperConsent: false };
const fail = (message: string) => ({ kind: 'manual', message });
const MIN_SEARCH = 2;
const SEARCH_DELAY_MS = 300;

/**
 * Inscrição manual (secretaria/organizador): o piloto pagou fora do sistema (ou não paga) e a equipe
 * cadastra no balcão. Começa pela BUSCA de piloto, para não duplicar quem já tem cadastro; só se não
 * achar é que abre nome e e-mail. O termo assinado em papel é obrigatório.
 *
 * Mesmo padrão do `ReasonDialog`: o diálogo chama a API, mas quem fecha e recarrega a lista é o pai,
 * ao receber `created`. `open()` e `close()` são chamados pelo pai via `viewChild`.
 */
@Component({
  selector: 'app-manual-registration-dialog',
  imports: [SignalFormField, FormField, Control, Button],
  templateUrl: './manual-registration-dialog.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ManualRegistrationDialog {
  private readonly api = inject(StaffRegistrationsApi);

  readonly eventId = input.required<string>();
  /** Emite a inscrição criada; o pai mostra o aviso e recarrega a lista. */
  readonly created = output<StaffRegistrationDto>();

  private readonly dialog = viewChild.required<ElementRef<HTMLDialogElement>>('dialog');
  /** Só busca categorias e pilotos com o diálogo aberto (a tela de inscritos não paga por isso ao abrir). */
  private readonly opened = signal(false);
  protected readonly mode = signal<'search' | 'new'>('search');
  protected readonly selected = signal<PilotSearchItemDto | null>(null);

  protected readonly categories = httpResource<{ categories: EventCategoryDto[] }>(() =>
    this.opened() ? eventCategoriesUrl(this.eventId()) : undefined,
  );

  protected readonly model = signal<ManualFormModel>({ ...EMPTY });

  /**
   * Debounce com signals: o `query` muda a cada tecla; `toObservable` o transforma em stream (RxJS),
   * `debounceTime(300)` espera o usuário parar de digitar e `toSignal` devolve um signal. Assim o
   * `httpResource` abaixo só dispara uma busca por pausa, não uma por letra. (Alternativa: `effect` +
   * `setTimeout`; o RxJS deixa o "esperar e descartar o anterior" numa linha.)
   */
  private readonly debouncedQuery = toSignal(
    toObservable(computed(() => this.model().query)).pipe(
      debounceTime(SEARCH_DELAY_MS),
      map((q) => q.trim()),
    ),
    { initialValue: '' },
  );
  /** Termo que de fato vai para a API: 2+ caracteres e já assentado (igual ao que está no campo). */
  private readonly searchTerm = computed(() => {
    const term = this.debouncedQuery();
    const active = this.opened() && this.mode() === 'search' && !this.selected();
    return active && term.length >= MIN_SEARCH && term === this.model().query.trim() ? term : null;
  });
  protected readonly pilots = httpResource<{ pilots: PilotSearchItemDto[] }>(() => {
    const search = this.searchTerm();
    return search ? { url: PILOTS_URL, params: { search } } : undefined;
  });
  protected readonly results = computed(() => (this.searchTerm() && this.pilots.hasValue() ? this.pilots.value().pilots : []));
  protected readonly searchSettled = computed(() => this.searchTerm() !== null && this.pilots.hasValue() && !this.pilots.isLoading());
  protected readonly searchHint = computed(() =>
    this.model().query.trim().length < MIN_SEARCH ? `Digite ao menos ${MIN_SEARCH} letras do nome.` : null,
  );

  protected readonly manualForm = form(this.model, (p) => {
    validate(p.name, ({ value }) =>
      this.mode() === 'new' && value().trim().length < 2 ? fail('Informe o nome do piloto.') : undefined,
    );
    validate(p.email, ({ value }) => {
      const text = value().trim();
      return this.mode() === 'new' && text && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(text) ? fail('Informe um e-mail válido.') : undefined;
    });
    validate(p.categoryId, ({ value }) => (value() ? undefined : fail('Escolha a categoria.')));
    validate(p.raceNumber, ({ value }) => (RACE_NUMBER_PATTERN.test(value().trim()) ? undefined : fail('Use de 1 a 3 dígitos (ex.: 27 ou 05).')));
    validate(p.bike, ({ value }) => (value().trim().length >= 2 ? undefined : fail('Informe a moto (ex.: Honda CRF 250F).')));
    validate(p.team, ({ value }) => (value().trim().length > 60 ? fail('Use no máximo 60 caracteres.') : undefined));
    validate(p.whatsapp, ({ value }) => (value().trim() && normalizeWhatsapp(value()) === null ? fail(WHATSAPP_MESSAGE) : undefined));
    validate(p.paperConsent, ({ value }) =>
      value() ? undefined : fail('Confirme que o termo e a política de privacidade foram assinados em papel.'),
    );
  });

  protected readonly busy = signal(false);
  protected readonly error = signal<string | null>(null);
  /** Erros de campo vindos da API, válidos enquanto o formulário não muda. */
  private readonly serverErrors = signal<{ fields: Record<string, string>; snapshot: string } | null>(null);
  /** 409 PILOT_EMAIL_EXISTS: o e-mail digitado já é de um piloto; guarda o id para "Usar este piloto". */
  protected readonly emailTakenPilotId = signal<string | null>(null);
  protected readonly pilotError = signal<string | null>(null);

  protected fieldError(name: keyof ManualFormModel, serverPath = name as string): string | null {
    const server = this.serverErrors();
    const fromServer = server && server.snapshot === JSON.stringify(this.model()) ? server.fields[serverPath] : undefined;
    const state = this.manualForm[name]();
    if (!state.touched()) return fromServer ?? null;
    return state.errors()[0]?.message ?? fromServer ?? null;
  }

  open(): void {
    this.model.set({ ...EMPTY });
    this.manualForm().reset();
    this.mode.set('search');
    this.selected.set(null);
    this.error.set(null);
    this.pilotError.set(null);
    this.serverErrors.set(null);
    this.emailTakenPilotId.set(null);
    this.opened.set(true);
    this.dialog().nativeElement.showModal();
  }

  close(): void {
    this.dialog().nativeElement.close();
  }

  protected onClosed(): void {
    this.opened.set(false);
  }

  protected choose(pilot: PilotSearchItemDto): void {
    this.selected.set(pilot);
    this.pilotError.set(null);
    this.emailTakenPilotId.set(null);
    // Reaproveita o último número do piloto como sugestão, se a equipe ainda não digitou nenhum.
    if (pilot.lastRaceNumber && !this.model().raceNumber) this.model.update((m) => ({ ...m, raceNumber: pilot.lastRaceNumber! }));
  }

  protected changePilot(): void {
    this.selected.set(null);
    this.mode.set('search');
  }

  protected startNewPilot(): void {
    this.mode.set('new');
    this.selected.set(null);
    this.model.update((m) => ({ ...m, name: m.name || m.query.trim() }));
  }

  protected backToSearch(): void {
    this.mode.set('search');
    this.emailTakenPilotId.set(null);
  }

  /** O e-mail já era de um piloto cadastrado: troca o "novo" por ele (o nome vem do que a equipe digitou). */
  protected useExistingPilot(): void {
    const id = this.emailTakenPilotId();
    if (!id) return;
    this.choose({ id, name: this.model().name.trim(), emailMasked: null, lastRaceNumber: null });
    this.mode.set('search');
    this.error.set(null);
  }

  protected onSubmit(event: Event): void {
    event.preventDefault();
    this.error.set(null);
    this.pilotError.set(null);
    const picked = this.selected();
    if (this.mode() === 'search' && !picked) this.pilotError.set('Escolha um piloto da busca ou cadastre um novo.');
    void submit(this.manualForm, async () => {
      if (this.mode() === 'search' && !picked) return undefined;
      const m = this.model();
      const email = m.email.trim();
      const team = m.team.trim();
      const whatsapp = m.whatsapp.trim();
      this.busy.set(true);
      try {
        const row = await this.api.createManual(this.eventId(), {
          pilot: picked ? { existingPilotId: picked.id } : { name: m.name.trim(), ...(email ? { email } : {}) },
          eventCategoryId: m.categoryId,
          raceNumber: m.raceNumber.trim(),
          bike: m.bike.trim(),
          ...(team ? { team } : {}),
          ...(whatsapp ? { whatsapp } : {}),
          paperConsent: true,
        });
        this.created.emit(row);
        this.close();
      } catch (err) {
        this.onSubmitError(err);
      } finally {
        this.busy.set(false);
      }
      return undefined;
    });
  }

  private onSubmitError(err: unknown): void {
    const problem = toApiProblem(err);
    if (apiErrorCode(err) === 'PILOT_EMAIL_EXISTS' && err instanceof HttpErrorResponse) {
      const details = (err.error as { details?: { pilotId?: unknown } } | null)?.details;
      if (typeof details?.pilotId === 'string') this.emailTakenPilotId.set(details.pilotId);
    }
    const fields: Record<string, string> = {};
    for (const [path, message] of Object.entries(problem.fields)) {
      const key = path.startsWith('pilot.') ? path.slice('pilot.'.length) : path === 'eventCategoryId' ? 'categoryId' : path;
      fields[key] = message;
    }
    this.serverErrors.set({ fields, snapshot: JSON.stringify(this.model()) });
    this.error.set(this.emailTakenPilotId() ? 'Já existe um piloto com este e-mail.' : problem.message);
  }
}
