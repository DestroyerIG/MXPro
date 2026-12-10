import { httpResource } from '@angular/common/http';
import { ChangeDetectionStrategy, Component, type ElementRef, computed, effect, inject, output, signal, untracked, viewChild } from '@angular/core';
import { FormField as SignalFormField, form, maxLength, submit, validate } from '@angular/forms/signals';
import type { EventCategoryDto, EventDto, ScreenDto } from '@mxpro/shared';
import { toApiProblem } from '../../../../core/http/api-problem';
import { formatDateRange } from '../../../../shared/format/date-time';
import { Button } from '../../../../shared/ui/button/button';
import { Control, FormField } from '../../../../shared/ui/form-field/form-field';
import { pickDefaultEvent, todayInDefaultZone } from '../../event-dashboard/event-dashboard.service';
import { EVENTS_URL, eventCategoriesUrl } from '../../events/events-api';
import { ScreensApi } from '../screens-api';

interface ScreenModel {
  code: string;
  name: string;
}

const fail = (message: string) => ({ kind: 'screen', message });
/** Só evento público aparece no telão (a API recusa os outros). */
const SHOWABLE: readonly EventDto['status'][] = ['PUBLISHED', 'FINISHED'];

/**
 * Conectar uma TV (código + nome + o que mostrar) ou alterar uma já conectada (sem o código).
 * Código e nome usam Signal Forms; evento e categoria são selects simples, porque trocar o evento
 * precisa zerar a categoria (as categorias mudam de um evento para outro).
 */
@Component({
  selector: 'app-screen-dialog',
  imports: [SignalFormField, FormField, Control, Button],
  template: `
    <dialog
      #dialog
      aria-labelledby="screen-dialog-title"
      class="m-auto w-[min(30rem,calc(100vw-2rem))] rounded-lg border border-line bg-surface p-0 text-ink backdrop:bg-black/50"
      (cancel)="onCancel($event)"
    >
      <form novalidate class="grid gap-4 p-5" (submit)="onSubmit($event)">
        <h2 id="screen-dialog-title" class="text-lg font-bold">{{ editing() ? 'Alterar ' + editing()!.name : 'Conectar TV' }}</h2>
        @if (!editing()) {
          <ui-form-field label="Código que aparece na TV" required [error]="fieldError('code')">
            <input
              uiControl
              type="text"
              inputmode="numeric"
              autocomplete="off"
              class="font-mono text-lg tracking-[0.3em]"
              [formField]="screenForm.code"
            />
          </ui-form-field>
        }
        <ui-form-field label="Nome da TV" hint="Ex.: TV da largada, TV do box." required [error]="fieldError('name')">
          <input uiControl type="text" autocomplete="off" [formField]="screenForm.name" />
        </ui-form-field>
        <ui-form-field label="Evento" required [error]="selectError('eventId')">
          <select uiControl (change)="selectEvent($any($event.target).value)">
            <option value="" [selected]="eventId() === ''" disabled>Escolha o evento</option>
            @for (e of events(); track e.id) {
              <option [value]="e.id" [selected]="e.id === eventId()">{{ e.name }} ({{ dateRange(e) }})</option>
            }
          </select>
        </ui-form-field>
        @if (!events().length && eventList.hasValue()) {
          <p class="text-sm text-ink-2">Nenhum evento publicado. Publique o evento para mostrá-lo no telão.</p>
        }
        <ui-form-field label="O que mostrar" [error]="selectError('categoryId')">
          <select uiControl [disabled]="!eventId()" (change)="categoryId.set($any($event.target).value)">
            <option value="" [selected]="categoryId() === ''">Todas as categorias (rodízio)</option>
            @for (c of categories(); track c.category.id) {
              <option [value]="c.category.id" [selected]="c.category.id === categoryId()">Só {{ c.category.name }}</option>
            }
          </select>
        </ui-form-field>
        @if (error(); as message) {
          <p role="alert" class="text-sm font-bold text-danger-text">{{ message }}</p>
        }
        <div class="flex flex-wrap justify-end gap-2">
          <button uiButton type="button" variant="secondary" [disabled]="screenForm().submitting()" (click)="close()">Voltar</button>
          <button uiButton type="submit" [disabled]="screenForm().submitting()">{{ editing() ? 'Salvar' : 'Conectar' }}</button>
        </div>
      </form>
    </dialog>
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ScreenDialog {
  private readonly api = inject(ScreensApi);

  /** TV conectada ou alterada (o pai recarrega a lista e avisa). */
  readonly saved = output<{ screen: ScreenDto; paired: boolean }>();

  private readonly dialog = viewChild.required<ElementRef<HTMLDialogElement>>('dialog');
  /** TV em edição; null = conectar uma nova. */
  protected readonly editing = signal<ScreenDto | null>(null);
  /** Só busca os eventos quando o diálogo abre pela primeira vez. */
  private readonly opened = signal(false);

  protected readonly eventList = httpResource<{ events: EventDto[] }>(() => (this.opened() ? EVENTS_URL : undefined));
  protected readonly events = computed(() => {
    const all = this.eventList.hasValue() ? this.eventList.value().events : [];
    return all.filter((e) => SHOWABLE.includes(e.status));
  });

  protected readonly eventId = signal('');
  /** Conectar TV nova: escolhe sozinho o próximo evento publicado assim que a lista de eventos chegar. */
  private readonly autoPick = signal(false);
  /** '' = todas as categorias (rodízio). */
  protected readonly categoryId = signal('');
  private readonly categoryList = httpResource<{ categories: EventCategoryDto[] }>(() =>
    this.eventId() ? eventCategoriesUrl(this.eventId()) : undefined,
  );
  protected readonly categories = computed(() => (this.categoryList.hasValue() ? this.categoryList.value().categories : []));

  protected readonly model = signal<ScreenModel>({ code: '', name: '' });
  protected readonly screenForm = form(this.model, (p) => {
    validate(p.code, ({ value }) => (this.editing() || /^\d{4}$/.test(value().trim()) ? undefined : fail('Digite os 4 números que aparecem na TV.')));
    validate(p.name, ({ value }) => (value().trim() ? undefined : fail('Dê um nome para a TV (ex.: TV da largada).')));
    // `maxLength` também põe o atributo `maxlength` no campo (não dá para digitar além).
    maxLength(p.code, 4, { message: 'Digite os 4 números que aparecem na TV.' });
    maxLength(p.name, 40, { message: 'Use no máximo 40 caracteres.' });
  });

  protected readonly error = signal<string | null>(null);
  /** Escolher o evento é obrigatório: o aviso só aparece depois de tentar salvar. */
  private readonly triedSubmit = signal(false);
  /** Erros de campo vindos da API; valem enquanto nada muda no formulário. */
  private readonly serverErrors = signal<{ fields: Record<string, string>; snapshot: string } | null>(null);
  private snapshot(): string {
    return JSON.stringify([this.model(), this.eventId(), this.categoryId()]);
  }

  protected fieldError(name: keyof ScreenModel): string | null {
    const fromServer = this.serverError(name);
    if (fromServer) return fromServer;
    const state = this.screenForm[name]();
    return state.touched() ? (state.errors()[0]?.message ?? null) : null;
  }
  protected selectError(name: 'eventId' | 'categoryId'): string | null {
    const fromServer = this.serverError(name);
    if (fromServer) return fromServer;
    return name === 'eventId' && this.triedSubmit() && !this.eventId() ? 'Escolha o evento.' : null;
  }
  private serverError(name: string): string | undefined {
    const server = this.serverErrors();
    return server && server.snapshot === this.snapshot() ? server.fields[name] : undefined;
  }

  protected readonly dateRange = (e: EventDto) => formatDateRange(e.startDate, e.endDate);

  constructor() {
    // A lista de eventos pode chegar antes ou depois de abrir o diálogo: o effect cobre os dois casos.
    // `untracked`: só a chegada da lista (e o pedido de escolher) disparam; ler o evento atual, não.
    effect(() => {
      const events = this.events();
      if (!this.autoPick() || !this.eventList.hasValue()) return;
      untracked(() => {
        this.autoPick.set(false);
        if (!this.eventId()) this.eventId.set(pickDefaultEvent(events, todayInDefaultZone())?.id ?? '');
      });
    });
  }

  /** Conectar uma TV nova: já vem com o próximo evento publicado escolhido. */
  openPair(): void {
    this.reset(null);
    this.model.set({ code: '', name: '' });
    this.eventId.set('');
    this.categoryId.set('');
    this.autoPick.set(true);
    this.show();
  }

  openEdit(screen: ScreenDto): void {
    this.reset(screen);
    this.model.set({ code: '', name: screen.name });
    this.eventId.set(screen.eventId ?? '');
    this.categoryId.set(screen.categoryId ?? '');
    this.autoPick.set(false);
    this.show();
  }

  private reset(screen: ScreenDto | null): void {
    this.editing.set(screen);
    this.screenForm().reset();
    this.error.set(null);
    this.serverErrors.set(null);
    this.triedSubmit.set(false);
    this.opened.set(true);
  }

  private show(): void {
    this.dialog().nativeElement.showModal();
  }

  protected selectEvent(id: string): void {
    this.eventId.set(id);
    this.categoryId.set(''); // as categorias são de cada evento
  }

  /** Esc (evento `cancel` do <dialog>) durante o envio é ignorado: senão o erro da API ficaria escondido. */
  protected onCancel(event: Event): void {
    if (this.screenForm().submitting()) event.preventDefault();
  }

  close(): void {
    this.dialog().nativeElement.close();
  }

  protected onSubmit(event: Event): void {
    event.preventDefault();
    this.error.set(null);
    this.triedSubmit.set(true);
    if (!this.eventId()) {
      this.screenForm.name().markAsTouched();
      this.screenForm.code().markAsTouched();
      return;
    }
    void submit(this.screenForm, async () => {
      const snapshot = this.snapshot();
      const editing = this.editing();
      const body = { name: this.model().name.trim(), eventId: this.eventId(), categoryId: this.categoryId() || null };
      try {
        const screen = editing ? await this.api.update(editing.id, body) : await this.api.pair({ ...body, code: this.model().code.trim() });
        this.close();
        this.saved.emit({ screen, paired: !editing });
      } catch (err) {
        const problem = toApiProblem(err);
        if (Object.keys(problem.fields).length > 0) this.serverErrors.set({ fields: problem.fields, snapshot });
        else this.error.set(problem.message);
      }
      return undefined;
    });
  }
}
