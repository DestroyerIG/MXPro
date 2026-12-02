import { DestroyRef, Injectable, computed, inject, signal } from '@angular/core';
import type { LiveDayDto, LiveEventDto, LiveHeatDto } from '@mxpro/shared';
import { ConnectivityService } from '../../core/connectivity/connectivity.service';
import { LiveApi } from './live-api';

/** Quedas seguidas do SSE (sem nenhum `onopen` no meio) antes de passar para o polling. */
export const SSE_MAX_ERRORS = 3;
/** Intervalo do polling de reserva. */
export const POLL_MS = 3_000;
/** Em polling, de quanto em quanto tempo tenta o SSE de novo. */
export const SSE_RETRY_MS = 60_000;
/** Sem nenhuma mensagem (nem o ping de 20 s) por mais que isso: a tela avisa que pode estar velha. */
export const STALE_MS = 45_000;
const STALE_CHECK_MS = 1_000;
/** Uma bateria que a tela pediu por GET e não veio: as telas tentam de novo depois deste tempo. */
export const HEAT_RETRY_MS = 5_000;

/**
 * Fonte da classificação ao vivo (spec §5.4), usada pela página pública e pelo telão.
 *
 * **SSE (Server-Sent Events):** o `EventSource` do navegador mantém UMA resposta HTTP aberta e o servidor
 * empurra mensagens (`heat`, `on-air`) por ela. É só servidor → cliente, que é tudo o que o ao vivo precisa,
 * e o navegador já reconecta sozinho. Se ele cair 3 vezes seguidas (ou não existir), o feed passa a perguntar
 * por GET a cada 3 s e tenta o SSE de novo a cada 60 s.
 *
 * `@Injectable()` SEM `providedIn`: cada tela o coloca no próprio `providers`, então nasce com a tela e
 * morre com ela (o `DestroyRef` fecha a conexão e os timers). Um service de root ficaria com o stream aberto
 * depois que o usuário saísse da página.
 *
 * O estado sai em signals (o template lê direto, OnPush redesenha sozinho). Não há RxJS aqui porque as
 * fontes são callbacks do `EventSource` e timers simples; um Observable só acrescentaria cerimônia.
 */
@Injectable()
export class LiveFeed {
  private readonly api = inject(LiveApi);
  private readonly connectivity = inject(ConnectivityService);

  private readonly _event = signal<LiveEventDto | null>(null);
  readonly event = this._event.asReadonly();
  /** Última versão de cada bateria já recebida (por id). */
  private readonly _heats = signal<ReadonlyMap<string, LiveHeatDto>>(new Map());
  readonly heats = this._heats.asReadonly();
  private readonly _onAirHeatId = signal<string | null>(null);
  readonly onAirHeatId = this._onAirHeatId.asReadonly();
  private readonly _mode = signal<'sse' | 'polling'>('sse');
  readonly mode = this._mode.asReadonly();

  private readonly silent = signal(false);
  /** Offline ou mais de 45 s sem notícia do servidor: os dados na tela podem estar velhos. */
  readonly stale = computed(() => !this.connectivity.online() || this.silent());

  private eventId: string | null = null;
  private source: EventSource | null = null;
  private errors = 0;
  /** O stream já disse qual bateria está no ar: o GET do evento (que pode vir de cache) não sobrescreve. */
  private onAirFromStream = false;
  private lastMessageAt = 0;
  private pollInFlight = false;
  private destroyed = false;
  private staleTimer?: ReturnType<typeof setInterval>;
  private pollTimer?: ReturnType<typeof setInterval>;
  private retryTimer?: ReturnType<typeof setInterval>;

  constructor() {
    // DestroyRef: avisa quando o injetor da tela que forneceu o feed é destruído. É a hora de fechar o
    // EventSource e limpar os timers; sem isso, eles continuariam rodando (e gastando rede) para sempre.
    inject(DestroyRef).onDestroy(() => {
      this.destroyed = true;
      this.stop();
    });
  }

  /** Começa a acompanhar um evento: GET do evento + stream SSE. */
  connect(eventId: string): void {
    if (this.destroyed) return; // a tela já saiu (ex.: um GET terminou depois): não abre nada
    this.stop();
    this.eventId = eventId;
    this.onAirFromStream = false;
    this._mode.set('sse');
    this.touch();
    // O "silêncio" é medido pela última mensagem (`heat`, `on-air` ou o `ping` de 20 s) ou pelo último `onopen`.
    // O ping é um evento nomeado justamente para chegar aqui: entre baterias, ele é a prova de que a conexão vive.
    this.staleTimer = setInterval(
      () => this.silent.set(Date.now() - this.lastMessageAt > STALE_MS),
      STALE_CHECK_MS,
    );
    void this.loadEvent(eventId);
    this.openStream();
  }

  /**
   * Busca uma bateria por GET (ex.: o usuário abriu uma bateria encerrada que o stream não mandou).
   * Rejeita se o GET falhar: a tela decide se tenta de novo (ver `HEAT_RETRY_MS`).
   */
  async loadHeat(heatId: string): Promise<void> {
    this.mergeHeat(await this.api.heat(heatId));
  }

  /** Geral do dia da categoria (sem `day`, o servidor escolhe o dia). */
  loadDay(categoryId: string, day?: string): Promise<LiveDayDto> {
    if (!this.eventId) return Promise.reject(new Error('LiveFeed.loadDay antes de connect().'));
    return this.api.day(this.eventId, categoryId, day);
  }

  private async loadEvent(eventId: string): Promise<void> {
    try {
      const dto = await this.api.event(eventId);
      if (eventId !== this.eventId) return;
      this._event.set(dto);
      if (!this.onAirFromStream) this._onAirHeatId.set(dto.onAirHeatId);
    } catch {
      // Sem o evento agora: o stream e o polling continuam tentando trazer dados.
    }
  }

  private openStream(): void {
    this.closeSource();
    const id = this.eventId;
    if (id === null) return;
    if (typeof EventSource === 'undefined') {
      if (this._mode() !== 'polling') this.startPolling();
      return;
    }

    const es = new EventSource(this.api.streamUrl(id));
    this.source = es;
    es.onopen = () => {
      this.errors = 0;
      this.touch();
      if (this._mode() === 'polling') this.stopPolling();
      this._mode.set('sse');
    };
    es.onerror = () => {
      // Já em polling, esta era a nova tentativa de SSE: desiste e espera a próxima (60 s).
      if (this._mode() === 'polling') return this.closeSource();
      this.errors++;
      // CLOSED = o navegador não vai reconectar sozinho (ex.: 503 LIVE_BUSY, servidor lotado).
      if (this.errors >= SSE_MAX_ERRORS || es.readyState === EventSource.CLOSED) {
        this.closeSource();
        this.startPolling();
      }
    };
    // Ping: só avisa que a conexão está viva (zera o contador do `stale`); não traz dados.
    es.addEventListener('ping', () => this.touch());
    es.addEventListener('heat', (e) => {
      this.touch();
      this.mergeHeat(JSON.parse((e as MessageEvent<string>).data) as LiveHeatDto);
    });
    es.addEventListener('on-air', (e) => {
      this.touch();
      const { heatId } = JSON.parse((e as MessageEvent<string>).data) as { heatId: string | null };
      this.onAirFromStream = true;
      this._onAirHeatId.set(heatId);
      this._event.update((ev) => (ev ? { ...ev, onAirHeatId: heatId } : ev));
    });
  }

  private startPolling(): void {
    this.stopPolling();
    this._mode.set('polling');
    this.errors = 0;
    void this.poll();
    this.pollTimer = setInterval(() => void this.poll(), POLL_MS);
    this.retryTimer = setInterval(() => this.openStream(), SSE_RETRY_MS);
  }

  private stopPolling(): void {
    clearInterval(this.pollTimer);
    clearInterval(this.retryTimer);
    this.pollTimer = this.retryTimer = undefined;
  }

  /** Um ciclo do polling: o evento (diz qual bateria está no ar) e, se houver, essa bateria. */
  private async poll(): Promise<void> {
    const id = this.eventId;
    if (id === null || this.pollInFlight) return;
    this.pollInFlight = true;
    try {
      const dto = await this.api.event(id);
      if (id !== this.eventId || this._mode() !== 'polling') return;
      this.touch();
      this._event.set(dto);
      this._onAirHeatId.set(dto.onAirHeatId);
      if (dto.onAirHeatId) this.mergeHeat(await this.api.heat(dto.onAirHeatId));
    } catch {
      // Sem resposta: tenta de novo no próximo ciclo; o `stale` avisa se demorar.
    } finally {
      this.pollInFlight = false;
    }
  }

  /** Guarda a bateria só se for mais nova que a que já temos (mensagens podem chegar fora de ordem). */
  private mergeHeat(dto: LiveHeatDto): void {
    const current = this._heats().get(dto.heat.id);
    if (current && dto.version <= current.version) return;
    this._heats.update((map) => new Map(map).set(dto.heat.id, dto));
  }

  private touch(): void {
    this.lastMessageAt = Date.now();
    this.silent.set(false);
  }

  private closeSource(): void {
    this.source?.close();
    this.source = null;
  }

  private stop(): void {
    this.closeSource();
    this.stopPolling();
    clearInterval(this.staleTimer);
    this.staleTimer = undefined;
    this.eventId = null;
    this.errors = 0;
  }
}
