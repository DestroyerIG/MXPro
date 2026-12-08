import { Injectable, computed, signal } from '@angular/core';

export type ToastTone = 'info' | 'ok' | 'warn' | 'danger';

export interface ToastAction {
  /** Verbo da ação, ex.: "Desfazer". */
  label: string;
  run: () => void;
}

export interface Toast {
  id: number;
  message: string;
  tone: ToastTone;
  action?: ToastAction;
}

export interface ToastOptions {
  tone?: ToastTone;
  action?: ToastAction;
  /** Tempo na tela. Padrão: 5 s (tempo do "Desfazer" na pista). */
  durationMs?: number;
}

const MAX_VISIBLE = 3;

/**
 * Fila de toasts do app. Qualquer tela injeta e chama `show(...)`; o <ui-toast-outlet> (no App)
 * desenha a lista. Estado em signal: o outlet se atualiza sozinho quando a lista muda.
 *
 * Na pista o toast com "Desfazer" substitui o "tem certeza?" (docs/arquitetura.md §4.3).
 *
 * Anfitrião local: uma tela pode desenhar a lista DENTRO dela (a pista desenha na faixa de avisos, para
 * nenhum aviso flutuar por cima dos cartões). Enquanto houver anfitrião, o outlet global não desenha nada.
 */
@Injectable({ providedIn: 'root' })
export class ToastService {
  private seq = 0;
  private readonly timers = new Map<number, ReturnType<typeof setTimeout>>();
  private readonly _toasts = signal<readonly Toast[]>([]);
  readonly toasts = this._toasts.asReadonly();
  /** Quantas telas abertas desenham os toasts por conta própria (contador: na troca de rota, a nova pode abrir antes de a velha fechar). */
  private readonly localHosts = signal(0);
  /** Toasts desenhados por um anfitrião local (os criados enquanto ele existia e os que já estavam vivos quando ele abriu). */
  private readonly shownLocally = new Set<number>();
  /** computed(): derivado do contador; o outlet global lê este sinal e se esvazia sozinho. */
  readonly hostedLocally = computed(() => this.localHosts() > 0);

  /**
   * A tela passa a desenhar os toasts dentro dela. Devolve a função que desfaz isso (chamar ao destruir a
   * tela); chamar a devolução mais de uma vez não tem efeito.
   */
  hostLocally(): () => void {
    this.localHosts.update((n) => n + 1);
    // Os toasts já vivos passam a ser desenhados (e anunciados) pela tela: na saída, fecham junto com os dela,
    // para o outlet global não anunciar de novo o mesmo aviso.
    for (const t of this._toasts()) this.shownLocally.add(t.id);
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.localHosts.update((n) => n - 1);
      // Último anfitrião saiu: fecha o que ele mostrou. Assim o outlet global não anuncia de novo avisos já
      // lidos, e nenhum "Desfazer" da tela que fechou sobra apontando para ela.
      if (this.localHosts() === 0) {
        for (const id of [...this.shownLocally]) this.dismiss(id);
      }
    };
  }

  show(message: string, options: ToastOptions = {}): number {
    const id = ++this.seq;
    const toast: Toast = { id, message, tone: options.tone ?? 'info', action: options.action };
    this._toasts.update((list) => [...list, toast].slice(-MAX_VISIBLE));
    if (this.hostedLocally()) this.shownLocally.add(id);
    this.timers.set(id, setTimeout(() => this.dismiss(id), options.durationMs ?? 5000));
    return id;
  }

  dismiss(id: number): void {
    clearTimeout(this.timers.get(id));
    this.timers.delete(id);
    this.shownLocally.delete(id);
    this._toasts.update((list) => list.filter((t) => t.id !== id));
  }

  /** Executa a ação do toast (ex.: Desfazer) e o fecha. */
  runAction(id: number): void {
    const toast = this._toasts().find((t) => t.id === id);
    this.dismiss(id);
    toast?.action?.run();
  }
}
