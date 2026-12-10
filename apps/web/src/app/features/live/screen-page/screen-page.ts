import { HttpErrorResponse } from '@angular/common/http';
import { ChangeDetectionStrategy, Component, DestroyRef, computed, inject, signal } from '@angular/core';
import type { ScreenStateDto } from '@mxpro/shared';
import { BrandLogo } from '../../../shared/brand-logo/brand-logo';
import { LiveBoard } from '../live-board/live-board';
import { ScreenApi } from './screen-api';

/** Onde a TV guarda o próprio token (sobrevive a desligar a TV e reabrir o navegador). */
export const SCREEN_TOKEN_KEY = 'mxpro.telao';
/** Aguardando o código: pergunta rápido, para trocar para o telão logo depois de conectar no painel. */
export const PENDING_POLL_MS = 2_000;
/** Conectada: pergunta a cada 10 s se o painel trocou o evento ou a categoria (e mantém o "conectada"). */
export const PAIRED_POLL_MS = 10_000;
/** Sem resposta da API: tenta de novo depois disto. */
export const SCREEN_RETRY_MS = 5_000;

/** `localStorage` pode não existir (navegador de TV em modo privado): aí o token vale até fechar a página. */
const storage = {
  memory: null as string | null,
  get(): string | null {
    try {
      return localStorage.getItem(SCREEN_TOKEN_KEY);
    } catch {
      return this.memory;
    }
  },
  set(token: string | null): void {
    this.memory = token;
    try {
      if (token === null) localStorage.removeItem(SCREEN_TOKEN_KEY);
      else localStorage.setItem(SCREEN_TOKEN_KEY, token);
    } catch {
      // sem localStorage: fica só na memória
    }
  },
};

/**
 * Telão por código de pareamento (/telao, ADR 0013). Na primeira vez a TV mostra um código de 4 números; a
 * equipe digita o código no painel (Telões) e escolhe o evento e a categoria. Daí em diante a TV mostra o
 * telão escolhido e pergunta a cada 10 s se mudou: o painel troca o que ela mostra à distância.
 *
 * O ciclo é um `setTimeout` encadeado (e não `setInterval`): o próximo pedido só sai depois da resposta do
 * anterior, então uma rede lenta nunca acumula pedidos.
 */
@Component({
  selector: 'app-screen-page',
  imports: [BrandLogo, LiveBoard],
  template: `
    @if (boardEventId(); as eventId) {
      <!-- O @for com uma chave recria o telão do zero quando o painel troca o evento ou a categoria. -->
      @for (key of [boardKey()]; track key) {
        <app-live-board [eventId]="eventId" [categoria]="boardCategoryId() ?? undefined" />
      }
    } @else {
      <div class="fixed inset-0 grid place-items-center bg-live-bg p-[4vh] text-center text-live-text">
        <div class="grid justify-items-center gap-[3vh]">
          <app-brand-logo />
          @switch (view()) {
            @case ('pending') {
              <p class="text-[3.4vh] font-bold">Código desta TV</p>
              <p class="font-mono text-[18vh] leading-none font-bold tracking-[0.15em]" data-testid="screen-code">{{ code() }}</p>
              <p class="max-w-[80vw] text-[3vh]">No painel, abra <strong>Telões</strong> → <strong>Conectar TV</strong> e digite este código.</p>
              <p class="text-[2.2vh] text-live-muted">O código vale 10 minutos. Depois aparece outro sozinho.</p>
            }
            @case ('no-event') {
              <p class="text-[3.4vh] font-bold">{{ name() }} está conectada, mas sem evento.</p>
              <p class="text-[2.6vh] text-live-muted">Escolha o evento no painel, em Telões.</p>
            }
            @case ('offline') {
              <p role="alert" class="text-[3vh] font-bold">Não foi possível conectar. Tentando de novo…</p>
            }
            @default {
              <p role="status" class="text-[3vh] text-live-muted">Carregando…</p>
            }
          }
        </div>
      </div>
    }
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ScreenPage {
  private readonly api = inject(ScreenApi);

  private readonly state = signal<ScreenStateDto | null>(null);
  /** O último pedido falhou por rede (a tela de aviso só aparece se ainda não há nada para mostrar). */
  private readonly offline = signal(false);
  private timer: ReturnType<typeof setTimeout> | undefined;
  private destroyed = false;

  /** Valores simples (texto/nulo): o `computed` só avisa quando mudam, então a pergunta a cada 10 s não recria o telão. */
  protected readonly boardEventId = computed(() => {
    const s = this.state();
    return s?.status === 'PAIRED' ? s.eventId : null;
  });
  protected readonly boardCategoryId = computed(() => {
    const s = this.state();
    return s?.status === 'PAIRED' ? s.categoryId : null;
  });
  protected readonly boardKey = computed(() => `${this.boardEventId()}|${this.boardCategoryId() ?? ''}`);
  protected readonly code = computed(() => {
    const s = this.state();
    return s?.status === 'PENDING' ? s.code : '';
  });
  protected readonly name = computed(() => {
    const s = this.state();
    return s?.status === 'PAIRED' ? s.name : '';
  });
  protected readonly view = computed(() => {
    const s = this.state();
    if (s?.status === 'PENDING') return 'pending';
    if (s?.status === 'PAIRED') return 'no-event';
    return this.offline() ? 'offline' : 'loading';
  });

  constructor() {
    inject(DestroyRef).onDestroy(() => {
      this.destroyed = true;
      clearTimeout(this.timer);
    });
    void this.cycle();
  }

  private async cycle(): Promise<void> {
    let delay = SCREEN_RETRY_MS;
    try {
      const token = storage.get();
      if (token) {
        this.state.set(await this.api.state(token));
      } else {
        const created = await this.api.create();
        storage.set(created.token);
        this.state.set({ status: 'PENDING', code: created.code, expiresAt: created.expiresAt });
      }
      this.offline.set(false);
      delay = this.state()?.status === 'PENDING' ? PENDING_POLL_MS : PAIRED_POLL_MS;
    } catch (err) {
      if (err instanceof HttpErrorResponse && err.status === 404) {
        // Código vencido ou TV desconectada no painel: esquece o token e pede um código novo já.
        storage.set(null);
        this.state.set(null);
        delay = 0;
      } else {
        this.offline.set(true);
      }
    }
    if (!this.destroyed) this.timer = setTimeout(() => void this.cycle(), delay);
  }
}
