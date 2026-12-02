import {
  ChangeDetectionStrategy,
  Component,
  DOCUMENT,
  DestroyRef,
  ElementRef,
  afterNextRender,
  computed,
  effect,
  inject,
  isDevMode,
  signal,
  untracked,
  viewChild,
} from '@angular/core';
import { ActivatedRoute, RouterLink } from '@angular/router';
import { SessionService } from '../../../core/auth/session.service';
import { ConnectivityService } from '../../../core/connectivity/connectivity.service';
import { AppUpdate } from '../../../core/pwa/app-update.service';
import { formatCountdown, formatPenalty, msToDisplay } from '../../../shared/format/race-time';
import { Button } from '../../../shared/ui/button/button';
import { StatusBadge } from '../../../shared/ui/status-badge/status-badge';
import { ToastService } from '../../../shared/ui/toast/toast.service';
import { OffListKeypad } from './off-list-keypad';
import { PilotCard, type TapMode } from '../pilot-card/pilot-card';
import { type TimingEvent, type TimingEventType, entryKeyOf } from '../timing.model';
import { TimingOutbox } from '../timing-outbox.service';
import { TimingSession } from '../timing-session.service';

/** Motivo da recusa do servidor, em linguagem de pista (ficam visíveis, nunca são apagados). */
const REJECT_REASON: Record<NonNullable<TimingEvent['rejectCode']>, string> = {
  INVALID: 'lançamento inválido',
  WRONG_HEAT: 'lançamento de outra bateria',
  NOT_IN_HEAT: 'o piloto não está nesta bateria',
  WRONG_USER: 'lançado por outra pessoa',
};
const EVENT_LABEL: Partial<Record<TimingEventType, string>> = {
  LAP_PASS: 'passagem',
  PENALTY: 'penalidade',
  DSQ: 'desclassificação',
  FINISH_FLAG: 'bandeirada',
  HEAT_START: 'largada',
  UNDO: 'desfazer',
};
/**
 * Motivo de o servidor recusar o envio de uma bateria inteira, em linguagem de pista (o código técnico
 * `HEAT_NOT_FOUND`/`HTTP_400` não diz nada a quem está na pista). Código desconhecido: mensagem genérica.
 */
const SYNC_ERROR_REASON: Record<string, string> = {
  HEAT_NOT_FOUND: 'a bateria não existe mais no servidor (pode ter sido apagada)',
  VALIDATION_ERROR: 'o servidor não aceitou o formato dos lançamentos (atualize o app)',
  BAD_REQUEST: 'o servidor não aceitou o formato dos lançamentos (atualize o app)',
  INVALID_CURSOR: 'não foi possível ler os lançamentos dos outros aparelhos',
  FORBIDDEN: 'seu perfil não tem permissão para cronometrar',
  NOT_FOUND: 'endereço da bateria não encontrado no servidor',
};
const SYNC_ERROR_FALLBACK = 'erro inesperado do servidor';

/** Tempo do aviso de toque repetido (mesmo do "Desfazer" padrão). */
const SUSPECT_HIGHLIGHT_MS = 5_000;

/**
 * Tela de cronometragem para tablet (docs/arquitetura.md §4.3, PDF página 6).
 *
 * Regras de interação da pista:
 * - Um toque no cartão = uma passagem. Sem "tem certeza?": quem corrige é o "Desfazer".
 * - Penalidade e Desclassificar ARMAM o próximo toque (o cartão tocado recebe a ação).
 *   Tocar de novo no botão ou Esc desarma.
 * - Penalidade, DSQ e bandeirada mostram aviso com "Desfazer". Passagem não mostra aviso:
 *   a confirmação é o cartão laranja + a lista de últimas passagens (aviso a cada volta cobriria a tela).
 */
@Component({
  selector: 'app-timing-board',
  imports: [Button, StatusBadge, PilotCard, OffListKeypad, RouterLink],
  templateUrl: './timing-board.html',
  // providers no componente: estas instâncias pertencem a ESTA tela e somem com ela.
  providers: [TimingSession, TimingOutbox],
  // window:beforeunload: o navegador pergunta antes de fechar/recarregar a aba (só quando há pendentes).
  host: {
    '(document:keydown.escape)': 'onEscape()',
    '(window:beforeunload)': 'onBeforeUnload($event)',
    '(document:visibilitychange)': 'onVisibilityChange()',
  },
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class TimingBoard {
  protected readonly session = inject(TimingSession);
  protected readonly outbox = inject(TimingOutbox);
  private readonly connectivity = inject(ConnectivityService);
  private readonly toasts = inject(ToastService);
  private readonly auth = inject(SessionService);
  /** Versão nova do app baixada: só avisa; quem atualiza é o cronometrista, entre baterias. */
  protected readonly appUpdate = inject(AppUpdate);
  private readonly heatId = inject(ActivatedRoute).snapshot.paramMap.get('heatId');

  protected readonly isDev = isDevMode();
  protected readonly simulateOffline = this.connectivity.simulateOffline;
  protected readonly mode = signal<TapMode>('lap');
  /** Piloto cuja última passagem ficou abaixo da volta mínima (cartão em âmbar enquanto o aviso dura). */
  protected readonly suspectRegistrationId = signal<string | null>(null);
  private suspectTimer?: ReturnType<typeof setTimeout>;
  /** A bateria do endereço não foi baixada neste aparelho: a tela mostra o aviso em vez da pista. */
  protected readonly noPack = signal(false);
  protected readonly keypadOpen = signal(false);
  protected readonly rejectedOpen = signal(false);
  /** Barra de ações (BANDEIRADA, Desfazer...): a altura dela empurra os avisos (toasts) para cima. */
  private readonly actionBar = viewChild<ElementRef<HTMLElement>>('actions');
  private readonly offListButton = viewChild('offListButton', { read: ElementRef<HTMLButtonElement> });
  private readonly noticesStrip = viewChild<ElementRef<HTMLElement>>('notices');
  private readonly keypadElement = viewChild(OffListKeypad, { read: ElementRef<HTMLElement> });
  /** Avisos que não cabem na faixa (altura fixa) e ficaram abaixo da parte visível. */
  protected readonly hiddenNotices = signal(0);

  protected readonly heatTitle = computed(() => {
    const h = this.session.heat();
    return `${h.label.toUpperCase()} • ${h.categoryName}`;
  });
  protected readonly clock = computed(() => {
    const remaining = this.session.remainingMs();
    return remaining === null ? '--:--' : formatCountdown(remaining);
  });
  protected readonly clockHint = computed(() => {
    const finish = this.session.finish();
    if (!finish) return '';
    if (finish.type === 'FIXED_LAPS') return `${finish.laps} voltas`;
    return (this.session.remainingMs() ?? 0) > 0 ? `restantes + ${finish.extraLaps} voltas` : `tempo esgotado: + ${finish.extraLaps} voltas`;
  });
  protected readonly penaltyLabel = computed(() => formatPenalty(this.session.defaultPenaltyMs()));
  protected readonly armedMessage = computed(() =>
    this.mode() === 'penalty' ? `Toque no piloto que recebe a penalidade (${this.penaltyLabel()}).`
    : this.mode() === 'dsq' ? 'Toque no piloto que será desclassificado.'
    : '',
  );
  protected readonly passes = computed(() =>
    this.session.passes().map((p) => ({ ...p, time: msToDisplay(p.lapMs) })),
  );

  /** Cartões que o cronometrista deve olhar duas vezes: possível duplicata de outro aparelho. */
  protected readonly duplicateKeys = computed(() => new Set(this.session.duplicates().map((d) => d.key)));
  /** Diferença entre duas largadas (outro aparelho), em segundos com vírgula. */
  protected readonly extraStartText = computed(() => {
    const warning = this.session.extraStartWarning();
    if (!warning) return '';
    return `Largada também registrada em outro aparelho (diferença de ${(Math.abs(warning.diffMs) / 1000).toFixed(1).replace('.', ',')} s)`;
  });
  /** Um erro por bateria (várias falhas da mesma bateria viram uma linha só). */
  protected readonly syncErrors = computed(() => {
    const byHeat = new Map(this.outbox.syncErrors().map((e) => [e.heatId, e]));
    return [...byHeat.values()].map((e) => ({
      ...e,
      scope: e.heatId === this.session.heat().id ? 'desta bateria' : 'de outra bateria',
      reason: SYNC_ERROR_REASON[e.code] ?? SYNC_ERROR_FALLBACK,
    }));
  });
  protected readonly rejected = computed(() =>
    this.session
      .events()
      .filter((e) => e.syncState === 'REJECTED')
      .map((e) => ({
        id: e.id,
        what: EVENT_LABEL[e.type] ?? 'lançamento',
        number: this.session.raceNumberOf(entryKeyOf(e)) || e.payload.raceNumber || '',
        reason: e.rejectCode ? REJECT_REASON[e.rejectCode] : 'recusado pelo servidor',
      })),
  );

  constructor() {
    // Abre a bateria do endereço (/cronometragem/:heatId): pacote e eventos vêm do IndexedDB, não da rede.
    const heatId = this.heatId;
    // Sem pacote salvo (endereço digitado, bateria nunca baixada) não há o que cronometrar: avisa e leva à lista.
    if (heatId) {
      void this.session.open(heatId).then((result) => {
        this.noPack.set(result === 'NO_PACK');
        if (result === 'OK') void this.keepScreenOn();
      });
    }
    const doc = inject(DOCUMENT);
    const body = doc.body;
    this.doc = doc;
    let resize: ResizeObserver | undefined;
    // Avisos (toasts) aparecem acima da barra de ações, para não cobrir BANDEIRADA/Desfazer/Penalidade.
    // A altura é MEDIDA (muda com a largura e a orientação), não estimada.
    // Conceito: afterNextRender roda uma vez depois que o DOM existe (e só no navegador); e o
    // ResizeObserver avisa a cada mudança de tamanho da barra (girar o aparelho, quebra de linha).
    let notices: MutationObserver | undefined;
    afterNextRender(() => {
      // Faixa de avisos: recalcula o "+N avisos abaixo" quando um aviso entra ou sai (MutationObserver).
      const strip = this.noticesStrip()?.nativeElement;
      if (strip && typeof MutationObserver !== 'undefined') {
        notices = new MutationObserver(() => this.measureNotices());
        notices.observe(strip, { childList: true, subtree: true });
      }
      const bar = this.actionBar()?.nativeElement;
      if (!bar || typeof ResizeObserver === 'undefined') return;
      resize = new ResizeObserver(() => {
        this.updateToastOffset(body);
        this.measureNotices(); // girar o aparelho muda a quebra de linha dos avisos
      });
      resize.observe(bar);
      if (strip) resize.observe(strip);
      const keypad = this.keypadElement()?.nativeElement;
      if (keypad) resize.observe(keypad);
    });
    // Teclado fora da lista abriu/fechou: passa a medir (ou deixa de somar) a altura dele no --toast-offset.
    // `untracked`: só o teclado é dependência deste effect; o resto é leitura de DOM.
    effect(() => {
      const keypad = this.keypadElement()?.nativeElement;
      untracked(() => {
        if (keypad) resize?.observe(keypad);
        this.updateToastOffset(body);
      });
    });
    // Ao sair da tela: a simulação é global (ConnectivityService é root) e o --toast-offset é do <body>.
    inject(DestroyRef).onDestroy(() => {
      this.destroyed = true;
      void this.wakeLock?.release().catch(() => undefined);
      clearTimeout(this.suspectTimer);
      this.connectivity.simulateOffline.set(false);
      resize?.disconnect();
      notices?.disconnect();
      body.style.removeProperty('--toast-offset');
      body.style.removeProperty('--toast-inset-right');
    });
  }

  private doc!: Document;
  private destroyed = false;
  private wakeLock: WakeLockSentinel | null = null;

  /**
   * Tela sempre acesa enquanto a bateria está aberta (Screen Wake Lock API): tablet que apaga a tela no meio
   * da prova perde toques. O navegador solta o pedido sozinho quando a aba fica oculta; por isso pede de
   * novo ao voltar a ficar visível. Sem suporte ou recusado: segue normal, sem aviso (não é crítico).
   */
  private async keepScreenOn(): Promise<void> {
    if (this.destroyed || !('wakeLock' in navigator)) return;
    try {
      const sentinel = await navigator.wakeLock.request('screen');
      if (this.destroyed) void sentinel.release().catch(() => undefined); // saiu da tela enquanto pedia
      else {
        if (this.wakeLock && !this.wakeLock.released) void this.wakeLock.release().catch(() => undefined);
        this.wakeLock = sentinel;
      }
    } catch {
      /* sem permissão, bateria fraca, aba oculta: nada a fazer */
    }
  }

  protected onVisibilityChange(): void {
    if (this.doc.visibilityState === 'visible' && this.session.opened() && !this.noPack()) void this.keepScreenOn();
  }

  /**
   * Avisos (toasts) aparecem acima de tudo que está docado no rodapé: a barra de ações e, em pé, o teclado
   * fora da lista (que fica logo acima dela). Deitado, o teclado vai para o lado: entra na margem direita.
   */
  private updateToastOffset(body: HTMLElement): void {
    const bar = this.actionBar()?.nativeElement;
    if (!bar) return;
    const keypad = this.keypadElement()?.nativeElement;
    const portrait = typeof matchMedia === 'function' && matchMedia('(orientation: portrait)').matches;
    const keypadHeight = keypad && portrait ? keypad.offsetHeight : 0;
    body.style.setProperty('--toast-offset', `${bar.offsetHeight + keypadHeight}px`);
    // Deitado, o teclado é uma coluna à direita: os avisos ficam na área à esquerda dele.
    body.style.setProperty('--toast-inset-right', `${keypad && !portrait ? keypad.offsetWidth : 0}px`);
  }

  /** Conta os avisos cujo fim fica abaixo da parte visível da faixa (o indicador não conta). */
  protected measureNotices(): void {
    const strip = this.noticesStrip()?.nativeElement;
    if (!strip) return;
    const visibleBottom = strip.scrollTop + strip.clientHeight;
    const hidden = Array.from(strip.children).filter(
      (c): c is HTMLElement => c instanceof HTMLElement && !c.hasAttribute('data-notices-more') && c.offsetTop + c.offsetHeight > visibleBottom + 1,
    ).length;
    this.hiddenNotices.set(hidden);
  }

  protected showHiddenNotices(): void {
    const strip = this.noticesStrip()?.nativeElement;
    strip?.scrollTo?.({ top: strip.scrollHeight, behavior: 'smooth' });
  }

  /** `key` identifica o cartão (inscrição do piloto, ou `#nº` no "fora da lista"). A gravação é assíncrona: o toque só aparece depois de salvo. */
  protected async onCardTap(key: string): Promise<void> {
    const mode = this.mode();
    if (mode === 'lap') {
      const event = await this.session.recordLap(key);
      if (event) this.checkRepeatedTap(key, event);
      return;
    }
    const number = this.session.raceNumberOf(key);
    this.mode.set('lap');
    if (mode === 'penalty' && this.session.defaultPenaltyMsOf(key) <= 0) {
      // Bateria com categorias misturadas: a do piloto tocado não tem penalidade padrão.
      this.toasts.show(`A categoria do #${number} não tem penalidade padrão configurada. Nada foi registrado.`, { tone: 'warn' });
      return;
    }
    const event = mode === 'penalty' ? await this.session.applyPenalty(key) : await this.session.disqualify(key);
    if (!event) return;
    this.notifyWithUndo(
      // Valor realmente aplicado (categoria do piloto tocado), não o da 1ª categoria.
      mode === 'penalty' ? `Penalidade de ${formatPenalty(event.payload.penaltyMs ?? 0)} aplicada ao #${number}` : `#${number} desclassificado`,
      event,
    );
  }

  /** Largada: grava HEAT_START. Com "Desfazer" no aviso, porque um toque acidental aqui bagunçaria o relógio. */
  protected async startHeat(): Promise<void> {
    const event = await this.session.start();
    if (event) this.notifyWithUndo('Largada registrada', event);
  }

  /** O horário é o do toque que abriu o teclado (a passagem), não o de "Registrar" (segundos depois). */
  private keypadOpenedAt = 0;

  protected openKeypad(): void {
    this.keypadOpenedAt = this.session.stamp();
    this.keypadOpen.set(true);
  }

  protected async onOffList(raceNumber: string): Promise<void> {
    this.closeKeypad();
    await this.session.recordOffListLap(raceNumber, this.keypadOpenedAt);
  }

  /** Fecha o teclado e devolve o foco a "Piloto fora da lista" (senão ele cairia no <body> com o teclado removido). */
  protected closeKeypad(): void {
    if (!this.keypadOpen()) return;
    this.keypadOpen.set(false);
    this.offListButton()?.nativeElement.focus();
  }

  protected onEscape(): void {
    this.mode.set('lap');
    this.closeKeypad();
  }

  protected onBeforeUnload(event: BeforeUnloadEvent): void {
    if (this.outbox.pendingCount() > 0) event.preventDefault();
  }

  protected undoDuplicate(eventId: string): void {
    void this.session.undo(eventId);
  }

  protected toggleMode(mode: Exclude<TapMode, 'lap'>): void {
    this.mode.update((current) => (current === mode ? 'lap' : mode));
  }

  protected async undoLast(): Promise<void> {
    this.mode.set('lap');
    this.suspectRegistrationId.set(null);
    const undone = await this.session.undoLast();
    if (undone) this.toasts.show(`Desfeito: ${this.describe(undone)}`, { tone: 'ok', durationMs: 3000 });
  }

  protected async finishFlag(): Promise<void> {
    this.mode.set('lap');
    const event = await this.session.finishFlag();
    if (event) this.notifyWithUndo('Bandeirada registrada', event);
  }

  /**
   * Decisão (docs/decisions/0001): passagem abaixo da volta mínima NÃO é bloqueada nem descartada
   * (nunca perder lançamento). A tela só avisa, com Desfazer, e marca o cartão. Quem invalida a
   * volta oficialmente é o motor de regras.
   */
  private checkRepeatedTap(key: string, event: TimingEvent): void {
    clearTimeout(this.suspectTimer);
    const lapMs = this.session.pilots().find((p) => p.entry.key === key)?.lastLapMs;
    const minLapMs = this.session.minLapMsOf(key);
    if (lapMs === null || lapMs === undefined || lapMs >= minLapMs) {
      this.suspectRegistrationId.set(null);
      return;
    }
    const n = this.session.raceNumberOf(key);
    this.suspectRegistrationId.set(key);
    this.suspectTimer = setTimeout(() => this.suspectRegistrationId.set(null), SUSPECT_HIGHLIGHT_MS);
    this.toasts.show(`Volta de ${msToDisplay(lapMs, 1)} no #${n}, abaixo da mínima (${msToDisplay(minLapMs)}). Toque repetido?`, {
      tone: 'warn',
      durationMs: SUSPECT_HIGHLIGHT_MS,
      action: {
        label: 'Desfazer',
        run: () => {
          void this.session.undo(event.id);
          this.suspectRegistrationId.set(null);
        },
      },
    });
  }

  /** Desfaz pelo aviso. A largada não volta atrás depois da 1ª passagem: diz o motivo em vez de falhar calado. */
  private undoEvent(event: TimingEvent): void {
    if (event.type === 'HEAT_START' && this.session.hasLap()) {
      this.toasts.show('A largada não pode ser desfeita depois da primeira passagem.', { tone: 'warn' });
      return;
    }
    void this.session.undo(event.id);
  }

  private notifyWithUndo(message: string, event: TimingEvent): void {
    this.toasts.show(message, {
      action: { label: 'Desfazer', run: () => this.undoEvent(event) },
    });
  }

  private describe(e: TimingEvent): string {
    const n = this.session.raceNumberOf(entryKeyOf(e));
    switch (e.type) {
      case 'LAP_PASS':
        return `passagem do #${n}`;
      case 'PENALTY':
        return `penalidade do #${n}`;
      case 'DSQ':
        return `desclassificação do #${n}`;
      case 'FINISH_FLAG':
        return 'bandeirada';
      default:
        return 'última ação';
    }
  }

  /**
   * Sessão vencida: leva ao login e volta para esta bateria depois. NÃO é o "Sair": pendentes não bloqueiam,
   * porque a fila continua no IndexedDB e sobe assim que a mesma pessoa entrar de novo.
   */
  protected reauthenticate(): void {
    void this.auth.reauthenticate(`/cronometragem/${this.heatId ?? ''}`);
  }

  /**
   * Sair (trocar de usuário no aparelho). Com lançamentos DESTE usuário ainda não enviados NÃO sai: eles continuam
   * no aparelho, mas só sobem enquanto o dono da sessão estiver entrado; melhor esperar a fila esvaziar.
   */
  protected requestLogout(): void {
    // Só os lançamentos de QUEM está saindo: os de outra pessoa continuam no aparelho e sobem quando ela entrar.
    const userId = this.auth.user()?.id;
    const pending = this.session.events().filter((e) => e.syncState === 'PENDING' && e.createdById === userId).length;
    if (pending > 0) {
      this.toasts.show(
        `Há ${pending} ${pending === 1 ? 'lançamento ainda não enviado' : 'lançamentos ainda não enviados'}. Espere a sincronização antes de sair.`,
        { tone: 'warn' },
      );
      return;
    }
    void this.auth.logout();
  }
}
