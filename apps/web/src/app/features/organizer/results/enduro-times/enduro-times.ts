import { NgTemplateOutlet } from '@angular/common';
import { HttpErrorResponse, httpResource } from '@angular/common/http';
import { ChangeDetectionStrategy, Component, DestroyRef, ElementRef, InjectionToken, computed, inject, input, linkedSignal, signal, viewChild } from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import { type EnduroGridDto, type EnduroGridRowDto, START_KEY, formatTimeMs, parseTimeInput } from '@mxpro/shared';
import { SessionService } from '../../../../core/auth/session.service';
import { isOfflineError, toApiProblem } from '../../../../core/http/api-problem';
import { formatCalendarDay, formatEventTime } from '../../../../shared/format/date-time';
import { Button } from '../../../../shared/ui/button/button';
import { ConfirmDialog } from '../../../../shared/ui/confirm-dialog/confirm-dialog';
import { StatusBadge } from '../../../../shared/ui/status-badge/status-badge';
import { Table } from '../../../../shared/ui/table/table';
import { type TabItem, Tabs } from '../../../../shared/ui/tabs/tabs';
import { ToastService } from '../../../../shared/ui/toast/toast.service';
import { ReasonDialog } from '../reason-dialog/reason-dialog';
import { ReopenDialog } from '../reopen-dialog/reopen-dialog';
import { type OfficialFormat, ResultsApi, enduroGridUrl } from '../results-api';
import {
  CLOCK_PART_MAX_LENGTH,
  type ClockPart,
  type ClockParts,
  chPenaltyText,
  clockPartsToMinute,
  controlDeviationText,
  controlIdealText,
  minuteToClockParts,
  minuteToClockText,
  parseClockText,
} from './enduro-ch';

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

/** As três caixas de uma célula, como texto (só dígitos). */
interface TimeParts {
  min: string;
  sec: string;
  ms: string;
}
type TimePart = keyof TimeParts;

/** Máximo de dígitos de cada caixa: minutos até 1440 (24 h), segundos 2, milésimos 3. */
const PART_MAX_LENGTH: Record<TimePart, number> = { min: 4, sec: 2, ms: 3 };

/** Um CH (controle de horário) da grade. */
type EnduroControl = EnduroGridDto['controls'][number];
/** Coluna hh:mm da grade: um CH ou a largada digitada. */
type ClockColumn = { key: string; name: string };

/**
 * Estado de uma célula editada. `parts` nulo = sem rascunho (mostra o valor salvo). Especial usa as três caixas
 * de tempo; CH usa as duas de horário (hh:mm). A chave da célula diz qual é (`ch_` = CH).
 */
interface CellEdit {
  parts: TimeParts | ClockParts | null;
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

/** Distribui um tempo salvo (ms) nas três caixas. 1 h ou mais continua em minutos: 3 725 300 ms vira 62 : 05 . 300. */
function toParts(ms: number): TimeParts {
  return { min: String(Math.floor(ms / 60_000)), sec: String(Math.floor(ms / 1000) % 60).padStart(2, '0'), ms: String(ms % 1000).padStart(3, '0') };
}

/**
 * Junta as caixas no texto que o `parseTimeInput` já entende (a validação continua toda lá). Caixa vazia vale
 * zero; milésimos completam à direita (3 = 300). Só converte minutos ≥ 60 para h:mm, formato que o parser lê.
 * As três vazias devolvem '' (= limpar o tempo).
 */
function toTimeText({ min, sec, ms }: TimeParts): string {
  if (min === '' && sec === '' && ms === '') return '';
  const millis = ms.padEnd(3, '0');
  const seconds = sec.padStart(2, '0'); // 5 vira 05 (vazio vira 00)
  const minutes = Number(min === '' ? '0' : min);
  if (minutes < 60) return `${minutes}:${seconds}.${millis}`;
  return `${Math.floor(minutes / 60)}:${String(minutes % 60).padStart(2, '0')}:${seconds}.${millis}`;
}

/**
 * Grade de tempos do enduro (/painel/resultados/:eventId/enduro/:eventCategoryId/:day): a equipe digita o
 * tempo de cada especial, cronometrado fora do sistema. Salva sozinha em lotes; a classificação (Total,
 * Dif., Pos., Pts) vem pronta da API e o front só exibe.
 */
@Component({
  selector: 'app-enduro-times',
  imports: [NgTemplateOutlet, RouterLink, Button, ConfirmDialog, ReasonDialog, ReopenDialog, StatusBadge, Table, Tabs],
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

  /** Descrição das três caixas de cada célula; o template a percorre com @for. Separador = texto fixo depois da caixa. */
  protected readonly parts: { part: TimePart; label: string; max: number; width: string; placeholder: string; separator: string }[] = [
    { part: 'min', label: 'minutos', max: PART_MAX_LENGTH.min, width: 'w-12', placeholder: 'min', separator: ':' },
    { part: 'sec', label: 'segundos', max: PART_MAX_LENGTH.sec, width: 'w-10', placeholder: 'seg', separator: '.' },
    { part: 'ms', label: 'milésimos', max: PART_MAX_LENGTH.ms, width: 'w-12', placeholder: 'mil', separator: '' },
  ];

  // ─── Edição ───
  private readonly edits = signal<Record<string, CellEdit>>({});

  /** O que as caixas mostram: o rascunho, se houver, ou o valor salvo distribuído em minutos, segundos e milésimos. */
  protected cellParts(row: EnduroGridRowDto, specialKey: string): TimeParts {
    const draft = this.edits()[cellKey(row.registrationId, specialKey)]?.parts;
    if (draft && 'min' in draft) return draft;
    const saved = row.times[specialKey];
    return saved === undefined ? { min: '', sec: '', ms: '' } : toParts(saved);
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

  /**
   * Digitou numa das três caixas: descarta o que não é dígito, corta no tamanho da caixa e guarda o rascunho.
   * Escrevemos o valor filtrado de volta no input porque o Angular só atualiza `[value]` quando o signal muda.
   * Completar a caixa (2 dígitos nos segundos, 3 nos milésimos) pula o foco para a seguinte.
   */
  protected onPartInput(row: EnduroGridRowDto, specialKey: string, part: TimePart, event: Event): void {
    const box = event.target as HTMLInputElement;
    const digits = box.value.replace(/\D/g, '').slice(0, PART_MAX_LENGTH[part]);
    if (box.value !== digits) box.value = digits;
    this.patchEdit(cellKey(row.registrationId, specialKey), { parts: { ...this.cellParts(row, specialKey), [part]: digits }, status: 'dirty' });
    if (digits.length < PART_MAX_LENGTH[part]) return;
    if (part === 'sec') this.focusBox(box.parentElement?.querySelector<HTMLInputElement>('input[data-part="ms"]'));
    else if (part === 'ms') this.focusNextCell(box);
  }

  /**
   * Colar um tempo completo ("4:05.300") numa das caixas: o `maxlength` cortaria o texto e o filtro de dígitos
   * o transformaria em "405" minutos. Então, se o texto tem `:` ou `.`, cancelamos a colagem normal
   * (`preventDefault`), passamos pelo `parseTimeInput` e espalhamos nas três caixas. Só dígitos segue o fluxo normal.
   */
  protected onPartPaste(event: ClipboardEvent, row: EnduroGridRowDto, specialKey: string): void {
    if (this.readonly()) {
      event.preventDefault(); // grade oficial: readonly bloqueia digitar, mas a colagem tratada por nós precisa do mesmo bloqueio
      return;
    }
    const pasted = (event.clipboardData?.getData('text') ?? '').trim();
    if (!/[:.,]/.test(pasted)) return;
    event.preventDefault();
    const key = cellKey(row.registrationId, specialKey);
    const parsed = parseTimeInput(pasted);
    if (parsed.ok) this.patchEdit(key, { parts: toParts(parsed.ms), status: 'dirty' });
    else this.patchEdit(key, { parts: this.cellParts(row, specialKey), status: 'error', message: parsed.message });
  }

  /** Foca a caixa e seleciona o conteúdo: o que a pessoa digitar substitui o valor que já estava lá (senão o maxlength ignora). */
  private focusBox(box: HTMLInputElement | null | undefined): void {
    box?.focus();
    box?.select();
  }

  /**
   * `focusout` (diferente de `blur`) sobe pelo DOM, então um único listener no grupo das três caixas pega a saída
   * de qualquer uma. `relatedTarget` é para onde o foco foi: se ainda está dentro do grupo, a pessoa só mudou de
   * caixa e não gravamos; só gravamos quando o foco sai das três.
   */
  protected onGroupFocusOut(event: FocusEvent, row: EnduroGridRowDto, special: { key: string; name: string }): void {
    const group = event.currentTarget as HTMLElement;
    if (event.relatedTarget instanceof Node && group.contains(event.relatedTarget)) return;
    this.commit(row, special);
  }

  /** Ao sair da célula: valida, pede o motivo se for correção, ou entra no próximo lote. */
  protected commit(row: EnduroGridRowDto, special: { key: string; name: string }): void {
    const key = cellKey(row.registrationId, special.key);
    const edit = this.edits()[key];
    if (!edit || edit.status !== 'dirty' || edit.parts === null || !('min' in edit.parts)) return;
    // Esta edição substitui qualquer envio ainda na fila para a célula (voltar ao valor salvo ou errar não pode mandar o valor antigo).
    this.queue.delete(key);
    // Ao sair, segundos aparecem com 2 dígitos (5 vira 05) e milésimos com 3 (3 vira 300).
    const parts = { ...edit.parts, sec: edit.parts.sec === '' ? '' : edit.parts.sec.padStart(2, '0'), ms: edit.parts.ms === '' ? '' : edit.parts.ms.padEnd(3, '0') };
    this.patchEdit(key, { ...edit, parts });
    const text = toTimeText(parts);
    const saved = row.times[special.key] ?? null;

    let timeMs: number | null = null;
    if (text !== '') {
      const parsed = parseTimeInput(text);
      if (!parsed.ok) {
        this.patchEdit(key, { parts, status: 'error', message: parsed.message });
        return;
      }
      timeMs = parsed.ms;
    }
    if (timeMs === saved) {
      this.patchEdit(key, null); // voltou ao valor salvo: nada a enviar
      return;
    }
    this.submit(key, { registrationId: row.registrationId, specialKey: special.key, timeMs }, saved, `Nº ${row.raceNumber} ${row.fullName} · ${special.name}`, formatTimeMs);
  }

  /**
   * Célula nova entra no lote; célula que já tinha valor é correção e exige motivo (a API também confere).
   * `format` mostra o antes/depois no diálogo (tempo m:ss.mmm na especial, hh:mm no CH).
   */
  private submit(key: string, item: QueuedTime, savedMs: number | null, label: string, format: (ms: number) => string): void {
    if (savedMs === null) {
      this.enqueue(key, item);
      return;
    }
    const to = item.timeMs === null ? 'apagado' : format(item.timeMs);
    this.correction.set({ key, item, label: `${label}: ${format(savedMs)} → ${to}` });
    this.reasonDialog()?.open();
  }

  // ─── CH (controle de horário): duas caixas hh:mm, mesma fila e mesmo diálogo das especiais ───

  /** Descrição das duas caixas do CH, como `parts` faz para as especiais. */
  protected readonly clockParts: { part: ClockPart; label: string; placeholder: string }[] = [
    { part: 'hh', label: 'hora', placeholder: 'hh' },
    { part: 'mm', label: 'minuto', placeholder: 'mm' },
  ];
  protected readonly clockMaxLength = CLOCK_PART_MAX_LENGTH;

  protected readonly hasControls = computed(() => (this.grid()?.controls.length ?? 0) > 0);
  /** Há CH nas regras e não há grid de largada do dia: a largada é digitada piloto a piloto (o grid é opcional). */
  protected readonly withoutStartGrid = computed(() => this.hasControls() && this.grid()?.startGridGenerated === false);
  /** Coluna da largada digitada: mesma célula hh:mm do CH, gravada com a chave `largada`. */
  protected readonly startColumn = { key: START_KEY, name: 'Largada' } as const;
  protected readonly startGridLink = computed(() => ['/painel/eventos', this.eventId(), 'enduro', this.eventCategoryId(), this.day(), 'grid']);

  /** Largada do grid, quando não foi digitada outra (no fuso do evento, o mesmo em que a equipe digita os CH). */
  protected gridStartText(row: EnduroGridRowDto, timeZone: string): string {
    return row.typedStartMinute === null && row.startAt !== null ? formatEventTime(row.startAt, timeZone) : '';
  }
  /** Valor salvo de uma célula hh:mm (minuto do dia): a largada digitada ou a passagem no CH. */
  private savedClock(row: EnduroGridRowDto, key: string): number | undefined {
    if (key === START_KEY) return row.typedStartMinute ?? undefined;
    return row.controls[key];
  }
  protected idealText(control: EnduroControl): string {
    return controlIdealText(control.idealOffsetMinutes);
  }
  protected chPenalty(row: EnduroGridRowDto): string {
    return chPenaltyText(row.result.chPenaltyMs);
  }
  /** Desvio do CH vindo da API (sem recalcular). Some enquanto a célula tem rascunho ainda não salvo. */
  protected deviationText(row: EnduroGridRowDto, control: EnduroControl, index: number): string {
    if (this.edits()[cellKey(row.registrationId, control.key)]?.parts) return '';
    const detail = row.result.controls[index];
    return detail ? controlDeviationText(detail.deviation) : '';
  }

  /** O que as duas caixas do CH mostram: o rascunho ou a passagem salva (minuto do dia). */
  protected controlParts(row: EnduroGridRowDto, controlKey: string): ClockParts {
    const draft = this.edits()[cellKey(row.registrationId, controlKey)]?.parts;
    if (draft && 'hh' in draft) return draft;
    const saved = this.savedClock(row, controlKey);
    return saved === undefined ? { hh: '', mm: '' } : minuteToClockParts(saved);
  }

  /** Digitou numa caixa do CH: só dígitos, 2 por caixa; completar a hora pula para o minuto, e o minuto para a próxima célula. */
  protected onClockInput(row: EnduroGridRowDto, controlKey: string, part: ClockPart, event: Event): void {
    const box = event.target as HTMLInputElement;
    const digits = box.value.replace(/\D/g, '').slice(0, CLOCK_PART_MAX_LENGTH);
    if (box.value !== digits) box.value = digits;
    this.patchEdit(cellKey(row.registrationId, controlKey), { parts: { ...this.controlParts(row, controlKey), [part]: digits }, status: 'dirty' });
    if (digits.length < CLOCK_PART_MAX_LENGTH) return;
    if (part === 'hh') this.focusBox(box.parentElement?.querySelector<HTMLInputElement>('input[data-part="mm"]'));
    else this.focusNextCell(box);
  }

  /** Colar "09:47" (ou "0947") numa caixa do CH distribui nas duas; texto inválido marca erro e não muda as caixas. */
  protected onClockPaste(event: ClipboardEvent, row: EnduroGridRowDto, controlKey: string): void {
    if (this.readonly()) {
      event.preventDefault();
      return;
    }
    const pasted = (event.clipboardData?.getData('text') ?? '').trim();
    if (/^\d{0,2}$/.test(pasted)) return; // até 2 dígitos: segue o filtro normal da caixa
    event.preventDefault();
    const key = cellKey(row.registrationId, controlKey);
    const parsed = parseClockText(pasted);
    if (parsed.ok) this.patchEdit(key, { parts: parsed.parts, status: 'dirty' });
    else this.patchEdit(key, { parts: this.controlParts(row, controlKey), status: 'error', message: parsed.message });
  }

  /** Mesmo `focusout` do grupo das especiais: só grava quando o foco sai das duas caixas. */
  protected onClockFocusOut(event: FocusEvent, row: EnduroGridRowDto, control: ClockColumn): void {
    const group = event.currentTarget as HTMLElement;
    if (event.relatedTarget instanceof Node && group.contains(event.relatedTarget)) return;
    this.commitControl(row, control);
  }

  /** Ao sair do CH (ou da largada): valida hh:mm e grava `timeMs = minuto do dia × 60 000` (formato que a API espera para `ch_` e `largada`). */
  protected commitControl(row: EnduroGridRowDto, control: ClockColumn): void {
    const key = cellKey(row.registrationId, control.key);
    const edit = this.edits()[key];
    if (!edit || edit.status !== 'dirty' || edit.parts === null || !('hh' in edit.parts)) return;
    this.queue.delete(key);
    // Ao sair, cada caixa preenchida aparece com 2 dígitos (9 vira 09).
    const parts = { hh: edit.parts.hh === '' ? '' : edit.parts.hh.padStart(2, '0'), mm: edit.parts.mm === '' ? '' : edit.parts.mm.padStart(2, '0') };
    const parsed = clockPartsToMinute(parts);
    if (!parsed.ok) {
      this.patchEdit(key, { parts, status: 'error', message: parsed.message });
      return;
    }
    if (parsed.minute !== null && parts.mm === '') parts.mm = '00';
    this.patchEdit(key, { ...edit, parts });
    const saved = this.savedClock(row, control.key);
    const savedMs = saved === undefined ? null : saved * 60_000;
    const timeMs = parsed.minute === null ? null : parsed.minute * 60_000;
    if (timeMs === savedMs) {
      this.patchEdit(key, null);
      return;
    }
    const format = (ms: number) => minuteToClockText(ms / 60_000);
    this.submit(key, { registrationId: row.registrationId, specialKey: control.key, timeMs }, savedMs, `Nº ${row.raceNumber} ${row.fullName} · ${control.name}`, format);
  }

  /** Enter vai para a próxima célula (Tab anda caixa a caixa, na ordem do DOM). */
  protected next(event: Event): void {
    event.preventDefault();
    this.focusNextCell(event.target as HTMLInputElement);
  }

  /** Enter na hora do CH vai para o minuto da mesma célula; no minuto, para a próxima célula. */
  protected nextFromClock(event: Event, part: ClockPart): void {
    if (part === 'mm') {
      this.next(event);
      return;
    }
    event.preventDefault();
    const box = event.target as HTMLInputElement;
    this.focusBox(box.parentElement?.querySelector<HTMLInputElement>('input[data-part="mm"]'));
  }

  /**
   * Foca a primeira caixa da célula seguinte: especiais do piloto, depois os CH dele, depois o piloto de baixo.
   * Pula células desabilitadas. Na última célula, tira o foco.
   */
  private focusNextCell(from: HTMLInputElement): void {
    const groups = [...(this.host.nativeElement as HTMLElement).querySelectorAll<HTMLElement>('[data-cell]')];
    const after = groups.slice(groups.indexOf(from.closest<HTMLElement>('[data-cell]')!) + 1);
    const target = after.map((g) => g.querySelector<HTMLInputElement>('input:not(:disabled)')).find((input) => input !== null);
    if (target) this.focusBox(target);
    else from.blur();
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
    this.patchEdit(key, { parts: this.edits()[key]?.parts ?? null, status: 'queued' });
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
    for (const [key] of batch) this.patchEdit(key, { parts: this.edits()[key]?.parts ?? null, status: 'saving' });
    let transient = false;
    try {
      const grid = await this.api.saveEnduroTimes(this.eventId(), this.eventCategoryId(), this.day(), { times: batch.map(([, t]) => t) });
      this.retryAttempt = 0;
      this.grid.set(grid);
      // Só fecha a célula que continua "Salvando…" com o valor enviado: se a pessoa a editou de novo enquanto o
      // lote voltava (dirty/queued), o que ela digitou vale mais que o valor salvo.
      for (const [key] of batch) if (this.edits()[key]?.status === 'saving') this.patchEdit(key, { parts: null, status: 'saved' });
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
        if (stillSaving) this.patchEdit(key, { parts: edit.parts, status: 'queued', message: transient ? RETRY_MESSAGE : undefined });
      } else if (stillSaving) {
        const message = Object.entries(problem.fields).find(([f]) => f.startsWith(`times.${index}.`))?.[1] ?? problem.message;
        this.patchEdit(key, { parts: edit.parts, status: 'error', message });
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
    // 4xx é definitivo: fica o erro na célula, sem repetir.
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

  // ─── Baixar o resultado oficial (mesmo padrão da revisão de motocross) ───
  /** Download em andamento: enquanto houver um, PDF e planilha ficam desabilitados (sem baixar duas vezes). */
  protected readonly downloading = signal(false);

  protected async download(officialResultId: string, format: OfficialFormat): Promise<void> {
    if (this.downloading()) return;
    this.downloading.set(true);
    try {
      await this.api.downloadOfficial(this.eventId(), officialResultId, format);
    } catch (err) {
      this.toasts.show(toApiProblem(err).message, { tone: 'danger' });
    } finally {
      this.downloading.set(false);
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
    if (r.result.status === 'OUT_OF_TIME') return '-';
    return r.result.status === 'INCOMPLETE' || r.result.totalMs === null ? 'Não completou' : formatTimeMs(r.result.totalMs);
  }
  protected positionText(r: EnduroGridRowDto): string {
    return r.result.status === 'OUT_OF_TIME' ? 'Fora do tempo máximo' : String(r.result.position ?? '-');
  }
  protected gapText(r: EnduroGridRowDto): string {
    const gap = r.result.gapMs;
    return r.result.status !== 'FINISHED' || gap === null ? '-' : gap === 0 ? '-' : `+${formatTimeMs(gap)}`;
  }
}
