import { HttpErrorResponse, httpResource } from '@angular/common/http';
import { ChangeDetectionStrategy, Component, DestroyRef, ElementRef, InjectionToken, computed, inject, input, linkedSignal, signal, viewChild } from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import { type EnduroGridDto, type EnduroGridRowDto, formatTimeMs, parseTimeInput } from '@mxpro/shared';
import { SessionService } from '../../../../core/auth/session.service';
import { isOfflineError, toApiProblem } from '../../../../core/http/api-problem';
import { formatCalendarDay } from '../../../../shared/format/date-time';
import { Button } from '../../../../shared/ui/button/button';
import { ConfirmDialog } from '../../../../shared/ui/confirm-dialog/confirm-dialog';
import { StatusBadge } from '../../../../shared/ui/status-badge/status-badge';
import { Table } from '../../../../shared/ui/table/table';
import { type TabItem, Tabs } from '../../../../shared/ui/tabs/tabs';
import { ToastService } from '../../../../shared/ui/toast/toast.service';
import { ReasonDialog } from '../reason-dialog/reason-dialog';
import { ReopenDialog } from '../reopen-dialog/reopen-dialog';
import { ResultsApi, enduroGridUrl } from '../results-api';

/**
 * Espera, em ms, depois da última edição antes de mandar o lote. Vem de um InjectionToken: o componente
 * lê `inject(ENDURO_SAVE_DEBOUNCE_MS)` e o teste troca o valor por um bem curto (`providers`), sem
 * precisar de timers falsos. É o jeito de o Angular tornar uma "constante" substituível.
 */
export const ENDURO_SAVE_DEBOUNCE_MS = new InjectionToken<number>('ENDURO_SAVE_DEBOUNCE_MS', { providedIn: 'root', factory: () => 800 });

/**
 * Esperas, em ms, entre as tentativas de reenviar um lote que falhou por rede ou erro 5xx (a conexão na pista
 * é ruim). Depois da última, repete a última. Também é um InjectionToken para o teste usar valores curtos.
 */
export const ENDURO_RETRY_DELAYS_MS = new InjectionToken<number[]>('ENDURO_RETRY_DELAYS_MS', { providedIn: 'root', factory: () => [2000, 5000, 10000] });

const RETRY_MESSAGE = 'Sem conexão. Tentando de novo…';

/** Falha passageira (sem rede ou 5xx): vale tentar de novo. 4xx é problema do dado e não adianta repetir. */
const isTransient = (err: unknown): boolean => isOfflineError(err) || (err instanceof HttpErrorResponse && err.status >= 500);

type CellStatus = 'dirty' | 'queued' | 'saving' | 'saved' | 'error';

/** Estado de uma célula editada. `text` nulo = sem rascunho (mostra o valor salvo). */
interface CellEdit {
  text: string | null;
  status: CellStatus;
  message?: string;
}

/** Um tempo esperando o lote (ou o motivo). `timeMs` nulo apaga o tempo. */
interface QueuedTime {
  registrationId: string;
  specialKey: string;
  timeMs: number | null;
  reason?: string;
}

interface PendingCorrection {
  key: string;
  item: QueuedTime;
  label: string;
}

const cellKey = (registrationId: string, specialKey: string) => `${registrationId}|${specialKey}`;

/**
 * Grade de tempos do enduro (/painel/resultados/:eventId/enduro/:eventCategoryId/:day): a equipe digita o
 * tempo de cada especial, cronometrado fora do sistema. Salva sozinha em lotes; a classificação (Total,
 * Dif., Pos., Pts) vem pronta da API e o front só exibe.
 */
@Component({
  selector: 'app-enduro-times',
  imports: [RouterLink, Button, ConfirmDialog, ReasonDialog, ReopenDialog, StatusBadge, Table, Tabs],
  templateUrl: './enduro-times.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class EnduroTimes {
  private readonly api = inject(ResultsApi);
  private readonly router = inject(Router);
  private readonly toasts = inject(ToastService);
  private readonly session = inject(SessionService);
  private readonly debounceMs = inject(ENDURO_SAVE_DEBOUNCE_MS);
  private readonly retryDelays = inject(ENDURO_RETRY_DELAYS_MS);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);

  // Parâmetros da rota (withComponentInputBinding).
  readonly eventId = input.required<string>();
  readonly eventCategoryId = input.required<string>();
  readonly day = input.required<string>();

  private readonly loaded = httpResource<EnduroGridDto>(() => enduroGridUrl(this.eventId(), this.eventCategoryId(), this.day()));
  /**
   * linkedSignal: começa com a grade carregada e deixa a tela trocá-la depois de cada gravação (a API
   * devolve a grade recalculada). Se a rota mudar de dia, volta a seguir o recurso.
   */
  protected readonly grid = linkedSignal<EnduroGridDto | null>(() => (this.loaded.hasValue() ? this.loaded.value() : null));
  protected readonly loadFailed = computed(() => this.loaded.error() !== undefined && this.grid() === null);
  protected reload(): void {
    this.loaded.reload();
  }

  protected readonly isOrganizer = computed(() => this.session.user()?.role === 'ORGANIZER');
  protected readonly readonly = computed(() => this.grid()?.state === 'OFFICIAL');
  protected readonly dayLabel = computed(() => formatCalendarDay(this.day()));
  protected readonly dayTabs = computed<TabItem[]>(() => {
    const days = this.grid()?.days ?? [];
    return days.length > 1 ? days.map((d) => ({ id: d, label: formatCalendarDay(d) })) : [];
  });
  protected readonly canOfficialize = computed(() => this.isOrganizer() && this.grid()?.state === 'READY');
  /** Há edição digitada, na fila ou em voo? Oficializar espera: o snapshot não pode sair antes do último tempo. */
  protected readonly hasPendingSaves = computed(() => Object.values(this.edits()).some((e) => e.status === 'dirty' || e.status === 'queued' || e.status === 'saving'));

  protected selectDay(day: string): void {
    void this.router.navigate(['/painel/resultados', this.eventId(), 'enduro', this.eventCategoryId(), day]);
  }

  // ─── Edição ───
  private readonly edits = signal<Record<string, CellEdit>>({});

  protected cellText(row: EnduroGridRowDto, specialKey: string): string {
    const edit = this.edits()[cellKey(row.registrationId, specialKey)];
    if (edit?.text !== undefined && edit.text !== null) return edit.text;
    const saved = row.times[specialKey];
    return saved === undefined ? '' : formatTimeMs(saved);
  }
  protected cellEdit(row: EnduroGridRowDto, specialKey: string): CellEdit | undefined {
    return this.edits()[cellKey(row.registrationId, specialKey)];
  }
  protected statusText(edit: CellEdit | undefined): string {
    switch (edit?.status) {
      case 'saving':
        return 'Salvando…';
      case 'queued':
        return edit.message ?? 'Salvando…';
      case 'saved':
        return 'Salvo';
      case 'error':
        return edit.message ?? 'Erro ao salvar.';
      default:
        return '';
    }
  }

  private patchEdit(key: string, edit: CellEdit | null): void {
    this.edits.update((all) => {
      const next = { ...all };
      if (edit) next[key] = edit;
      else delete next[key];
      return next;
    });
  }

  protected onInput(row: EnduroGridRowDto, specialKey: string, text: string): void {
    this.patchEdit(cellKey(row.registrationId, specialKey), { text, status: 'dirty' });
  }

  /** Ao sair da célula: valida, pede o motivo se for correção, ou entra no próximo lote. */
  protected commit(row: EnduroGridRowDto, special: { key: string; name: string }): void {
    const key = cellKey(row.registrationId, special.key);
    const edit = this.edits()[key];
    if (!edit || edit.status !== 'dirty' || edit.text === null) return;
    // Esta edição substitui qualquer envio ainda na fila para a célula (voltar ao valor salvo ou errar não pode mandar o valor antigo).
    this.queue.delete(key);
    const text = edit.text.trim();
    const saved = row.times[special.key] ?? null;

    let timeMs: number | null = null;
    if (text !== '') {
      const parsed = parseTimeInput(text);
      if (!parsed.ok) {
        this.patchEdit(key, { text: edit.text, status: 'error', message: parsed.message });
        return;
      }
      timeMs = parsed.ms;
    }
    if (timeMs === saved) {
      this.patchEdit(key, null); // voltou ao valor salvo: nada a enviar
      return;
    }
    const item: QueuedTime = { registrationId: row.registrationId, specialKey: special.key, timeMs };
    if (saved === null) {
      this.enqueue(key, item);
      return;
    }
    // Já havia tempo salvo: é correção, exige motivo (a API também confere).
    const to = timeMs === null ? 'apagado' : formatTimeMs(timeMs);
    this.correction.set({ key, item, label: `Nº ${row.raceNumber} ${row.fullName} · ${special.name}: ${formatTimeMs(saved)} → ${to}` });
    this.reasonDialog()?.open();
  }

  /** Enter vai para a próxima célula (Tab já faz o mesmo: a ordem do DOM é direita, depois a próxima linha). */
  protected next(event: Event): void {
    event.preventDefault();
    const inputs = [...(this.host.nativeElement as HTMLElement).querySelectorAll<HTMLInputElement>('input[data-cell]')];
    const at = inputs.indexOf(event.target as HTMLInputElement);
    const target = inputs[at + 1];
    if (target) target.focus();
    else (event.target as HTMLInputElement).blur();
  }

  // ─── Motivo da correção ───
  private readonly reasonDialog = viewChild(ReasonDialog);
  protected readonly correction = signal<PendingCorrection | null>(null);

  protected confirmCorrection(reason: string): void {
    const pending = this.correction();
    if (!pending) return;
    this.correction.set(null); // antes de fechar: o `closed` só desfaz quando ainda há correção pendente
    this.reasonDialog()?.close();
    this.enqueue(pending.key, { ...pending.item, reason });
  }

  /** Cancelar (ou Esc) devolve o valor antigo à célula. */
  protected cancelCorrection(): void {
    const pending = this.correction();
    if (!pending) return;
    this.correction.set(null);
    this.patchEdit(pending.key, null);
  }

  // ─── Lote ───
  private readonly queue = new Map<string, QueuedTime>();
  private timer: ReturnType<typeof setTimeout> | undefined;
  private inFlight = false;
  private retryAttempt = 0;
  private destroyed = false;

  private enqueue(key: string, item: QueuedTime): void {
    this.queue.set(key, item);
    this.patchEdit(key, { text: this.edits()[key]?.text ?? null, status: 'queued' });
    clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.flush(), this.debounceMs);
  }

  private async flush(): Promise<void> {
    if (this.inFlight) {
      // Uma gravação ainda não voltou: tenta de novo quando ela terminar (a ordem entre lotes importa).
      this.timer = setTimeout(() => void this.flush(), this.debounceMs);
      return;
    }
    const batch = [...this.queue];
    if (batch.length === 0) return;
    this.queue.clear();
    this.inFlight = true;
    for (const [key] of batch) this.patchEdit(key, { text: this.edits()[key]?.text ?? null, status: 'saving' });
    let transient = false;
    try {
      const grid = await this.api.saveEnduroTimes(this.eventId(), this.eventCategoryId(), this.day(), { times: batch.map(([, t]) => t) });
      this.retryAttempt = 0;
      this.grid.set(grid);
      // Só fecha a célula que continua "Salvando…" com o valor enviado: se a pessoa a editou de novo enquanto o
      // lote voltava (dirty/queued), o que ela digitou vale mais que o valor salvo.
      for (const [key] of batch) if (this.edits()[key]?.status === 'saving') this.patchEdit(key, { text: null, status: 'saved' });
    } catch (err) {
      transient = isTransient(err);
      this.onBatchError(batch, err, transient);
    } finally {
      this.inFlight = false;
      // A tela foi fechada com edições na fila enquanto esta gravação não voltava: manda agora. Falha de rede
      // não repete aqui (sem timers depois de destruir, senão seria um laço): o que sobrou fica na fila.
      if (this.destroyed && !transient && this.queue.size > 0) void this.flush();
    }
  }

  /**
   * A API grava o lote numa transação: se uma célula falha, nenhuma do lote entra. As células com erro
   * próprio mostram a mensagem; as demais voltam à fila e seguem no próximo lote. Falha de rede ou 5xx
   * devolve o lote inteiro à fila e tenta de novo com espera crescente.
   *
   * Regra de ouro: um valor mais novo da mesma célula nunca é sobrescrito pelo lote que voltou. Por isso
   * só devolve à fila quando a chave está livre e só mexe no estado da célula que continua "Salvando…".
   */
  private onBatchError(batch: [string, QueuedTime][], err: unknown, transient: boolean): void {
    const problem = toApiProblem(err);
    const failed = new Set<number>();
    for (const field of Object.keys(problem.fields)) {
      const index = /^times\.(\d+)\./.exec(field)?.[1];
      if (index !== undefined) failed.add(Number(index));
    }
    batch.forEach(([key, item], index) => {
      const edit = this.edits()[key];
      const stillSaving = edit?.status === 'saving';
      if (transient || (failed.size > 0 && !failed.has(index))) {
        if (!this.queue.has(key)) this.queue.set(key, item);
        if (stillSaving) this.patchEdit(key, { text: edit.text, status: 'queued', message: transient ? RETRY_MESSAGE : undefined });
      } else if (stillSaving) {
        const message = Object.entries(problem.fields).find(([f]) => f.startsWith(`times.${index}.`))?.[1] ?? problem.message;
        this.patchEdit(key, { text: edit.text, status: 'error', message });
      }
    });
    if (transient) {
      // Rede ou servidor fora: recarregar a grade não adianta. Espera crescente, parando na última do vetor.
      const delay = this.retryDelays[Math.min(this.retryAttempt, this.retryDelays.length - 1)] ?? this.debounceMs;
      this.retryAttempt++;
      if (this.queue.size > 0 && !this.destroyed) {
        clearTimeout(this.timer);
        this.timer = setTimeout(() => void this.flush(), delay);
      }
      return;
    }
    this.retryAttempt = 0;
    // Estado mudou por fora (dia oficializado, valor corrigido por outra pessoa): recarrega a grade.
    this.loaded.reload();
    if (this.queue.size > 0 && !this.destroyed) this.timer = setTimeout(() => void this.flush(), this.debounceMs);
  }

  // ─── Oficializar e reabrir (mesmos diálogos da revisão de motocross) ───
  private readonly officializeDialog = viewChild<ConfirmDialog>('officializeDialog');
  private readonly reopenDialog = viewChild(ReopenDialog);
  protected readonly officializing = signal(false);

  protected openOfficialize(): void {
    if (this.hasPendingSaves()) return; // o botão já fica desabilitado; isto cobre o clique que chega junto com o blur
    this.officializeDialog()?.open();
  }
  protected openReopen(): void {
    this.reopenDialog()?.open();
  }

  protected async officialize(): Promise<void> {
    if (this.officializing()) return;
    this.officializing.set(true);
    try {
      const revision = await this.api.officialize(this.eventId(), this.eventCategoryId(), this.day());
      this.toasts.show(`Resultado oficializado (revisão ${revision.revision}).`, { tone: 'ok' });
      this.loaded.reload();
    } catch (err) {
      this.toasts.show(toApiProblem(err).message, { tone: 'danger' });
    } finally {
      this.officializing.set(false);
    }
  }

  constructor() {
    // Sai da tela com edição pendente: manda o que falta agora, sem esperar o tempo do lote.
    inject(DestroyRef).onDestroy(() => {
      this.destroyed = true;
      clearTimeout(this.timer);
      // Com gravação em andamento, o `finally` do flush manda o que sobrou quando ela voltar.
      if (this.queue.size > 0 && !this.inFlight) void this.flush();
    });
  }

  protected totalText(r: EnduroGridRowDto): string {
    return r.result.status === 'INCOMPLETE' || r.result.totalMs === null ? 'Não completou' : formatTimeMs(r.result.totalMs);
  }
  protected gapText(r: EnduroGridRowDto): string {
    const gap = r.result.gapMs;
    return r.result.status === 'INCOMPLETE' || gap === null ? '-' : gap === 0 ? '-' : `+${formatTimeMs(gap)}`;
  }
}
