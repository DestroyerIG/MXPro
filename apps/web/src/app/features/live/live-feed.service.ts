import { DestroyRef, Injectable, computed, inject, signal } from '@angular/core';
import type { LiveDayDto, LiveEventDto, LiveHeatDto, LiveHeatSummaryDto } from '@mxpro/shared';
import { ConnectivityService } from '../../core/connectivity/connectivity.service';
import { LiveApi } from './live-api';

/** Categoria e dia cujo resultado mudou (mensagens `official` e `day` do stream). */
export interface OfficialChange {
  categoryId: string;
  day: string;
}

/**
 * Quedas seguidas do SSE (sem nenhum `onopen` nem mensagem no meio) antes de passar para o polling. Depois de um
 * `event: error` do servidor, o `onopen` não zera a contagem: só uma mensagem.
 */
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
 * Geral do dia do Enduro: as telas buscam de novo neste intervalo além do aviso `day` do stream (cobre o
 * polling, que não recebe avisos, e um aviso perdido numa queda).
 */
export const ENDURO_REFRESH_MS = 30_000;
/** Em SSE, de quanto em quanto tempo relê o resumo do evento (baterias novas, horários, patrocinadores). */
export const EVENT_REFRESH_MS = 60_000;

/**
 * Fonte da classificação ao vivo (spec §5.4), usada pela página pública e pelo telão.
 *
 * **SSE (Server-Sent Events):** o `EventSource` do navegador mantém UMA resposta HTTP aberta e o servidor
 * empurra mensagens (`heat`, `on-air`, `official`, `day`) por ela. É só servidor → cliente, que é tudo o que o ao vivo precisa,
 * e o navegador já reconecta sozinho. Se ele cair 3 vezes seguidas (ou não existir), o feed passa a perguntar
 * por GET a cada 3 s e tenta o SSE de novo a cada 60 s.
 *
 * Mensagens perdidas (queda curta, API reiniciando, polling) se recuperam assim: a cada reconexão o feed relê
 * o evento e busca de novo as baterias guardadas que divergem do resumo; em SSE, o resumo é relido a cada 60 s
 * e quando o stream cita uma bateria que ele não conhece; em polling, cada ciclo busca também as baterias
 * guardadas cuja `version` no resumo passou a delas, que mudaram de status ou que seguem em prova.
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
  /**
   * Último aviso `official` do stream (oficializou ou reabriu uma categoria num dia; `categoryId` do catálogo).
   * Um objeto novo a cada mensagem, então duas mensagens iguais seguidas também avisam a tela.
   */
  private readonly _officialChanged = signal<OfficialChange | null>(null);
  readonly officialChanged = this._officialChanged.asReadonly();
  /**
   * Último aviso `day` do stream: tempos do Enduro digitados (ou o grid de largada dele) mudaram a geral do dia.
   * Também um objeto novo a cada mensagem.
   */
  private readonly _dayChanged = signal<OfficialChange | null>(null);
  readonly dayChanged = this._dayChanged.asReadonly();

  private readonly silent = signal(false);
  /** Offline ou mais de 45 s sem notícia do servidor: os dados na tela podem estar velhos. */
  readonly stale = computed(() => !this.connectivity.online() || this.silent());

  private eventId: string | null = null;
  private source: EventSource | null = null;
  private errors = 0;
  /**
   * O servidor mandou `event: error` (a foto inicial falhou depois do 200). O navegador reabre sozinho e o
   * `onopen` da reabertura não zera a contagem: só uma mensagem de verdade prova que o stream voltou a funcionar.
   */
  private serverFailed = false;
  /** O stream já disse qual bateria está no ar: o GET do evento (que pode vir de cache) não sobrescreve. */
  private onAirFromStream = false;
  private lastMessageAt = 0;
  /** O stream já abriu uma vez nesta conexão: o próximo `onopen` é uma reconexão (pode ter perdido mensagens). */
  private opened = false;
  private eventInFlight = false;
  /** Baterias fora do resumo que já motivaram uma releitura do evento (não relê a cada mensagem). */
  private readonly unknownHeats = new Set<string>();
  private pollInFlight = false;
  private destroyed = false;
  private staleTimer?: ReturnType<typeof setInterval>;
  private pollTimer?: ReturnType<typeof setInterval>;
  private retryTimer?: ReturnType<typeof setInterval>;
  private refreshTimer?: ReturnType<typeof setInterval>;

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
    this.opened = false;
    this.unknownHeats.clear();
    this._mode.set('sse');
    this.touch();
    // O "silêncio" é medido pela última mensagem (`heat`, `on-air` ou o `ping` de 20 s) ou pelo último `onopen`.
    // O ping é um evento nomeado justamente para chegar aqui: entre baterias, ele é a prova de que a conexão vive.
    this.staleTimer = setInterval(
      () => this.silent.set(Date.now() - this.lastMessageAt > STALE_MS),
      STALE_CHECK_MS,
    );
    // Em SSE o resumo do evento não vem pelo stream: relê de tempos em tempos (no polling, cada ciclo já relê).
    this.refreshTimer = setInterval(() => {
      if (this._mode() === 'sse') void this.resync(false);
    }, EVENT_REFRESH_MS);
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

  /** Relê o evento. Devolve o resumo novo, ou null se falhou (ou a tela trocou de evento no meio). */
  private async loadEvent(eventId: string): Promise<LiveEventDto | null> {
    this.eventInFlight = true;
    try {
      const dto = await this.api.event(eventId);
      if (eventId !== this.eventId) return null;
      // O stream é mais novo que o GET (que pode vir do cache de 2 s): depois de um `on-air`, o "no ar" é dele.
      this._event.set(this.onAirFromStream ? { ...dto, onAirHeatId: this._onAirHeatId() } : dto);
      if (!this.onAirFromStream) this._onAirHeatId.set(dto.onAirHeatId);
      return dto;
    } catch {
      // Sem o evento agora: o stream e o polling continuam tentando trazer dados.
      return null;
    } finally {
      this.eventInFlight = false;
    }
  }

  /**
   * Relê o evento e busca de novo as baterias guardadas que divergem do resumo novo.
   * `afterGap`: veio de uma reconexão; o "no ar" volta a valer pelo GET (o stream reenvia o dele ao conectar)
   * e as baterias em prova também são buscadas, porque podem ter perdido voltas durante a queda.
   */
  private async resync(afterGap: boolean): Promise<void> {
    const id = this.eventId;
    if (id === null) return;
    if (afterGap) this.onAirFromStream = false;
    const dto = await this.loadEvent(id);
    if (!dto) return;
    await this.refreshHeats(this.staleHeats(dto.heats, afterGap));
  }

  /**
   * Baterias guardadas que o resumo diz estarem diferentes: a `version` do resumo passou a da guardada (ex.: o
   * painel corrigiu uma bateria encerrada), o status mudou, ou (com `includeRunning`) seguem em prova e podem
   * ter mudado desde a última classificação recebida.
   */
  private staleHeats(summaries: readonly LiveHeatSummaryDto[], includeRunning: boolean): string[] {
    const stored = this._heats();
    return summaries
      .filter((s) => {
        const dto = stored.get(s.id);
        return (
          dto !== undefined &&
          (s.version > dto.version || dto.heat.status !== s.status || (includeRunning && s.status === 'IN_PROGRESS'))
        );
      })
      .map((s) => s.id);
  }

  /** Busca as baterias em paralelo; uma que falha não impede as outras (o próximo ciclo tenta de novo). */
  private async refreshHeats(ids: Iterable<string>): Promise<void> {
    const eventId = this.eventId;
    await Promise.allSettled(
      [...new Set(ids)].map(async (heatId) => {
        const dto = await this.api.heat(heatId);
        if (eventId === this.eventId) this.mergeHeat(dto);
      }),
    );
  }

  /** O stream citou uma bateria fora do resumo (criada depois que a página abriu): relê o evento. */
  private ensureKnown(heatId: string | null): void {
    const id = this.eventId;
    if (heatId === null || id === null || this.eventInFlight || this.unknownHeats.has(heatId)) return;
    if (this._event()?.heats.some((h) => h.id === heatId)) return;
    // Uma vez por bateria: se nem o resumo novo a conhece, não vira um GET por mensagem (a releitura de 60 s cobre).
    this.unknownHeats.add(heatId);
    void this.loadEvent(id);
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
      if (!this.serverFailed) this.errors = 0;
      this.touch();
      // Reconexão (o navegador reabriu sozinho) ou volta do polling: o que mudou no intervalo pode ter se perdido.
      const afterGap = this.opened || this._mode() === 'polling';
      this.opened = true;
      if (this._mode() === 'polling') this.stopPolling();
      this._mode.set('sse');
      if (afterGap) void this.resync(true);
    };
    es.onerror = (e) => {
      // Já em polling, esta era a nova tentativa de SSE: desiste e espera a próxima (60 s).
      if (this._mode() === 'polling') return this.closeSource();
      // `event: error` do servidor chega aqui também: uma mensagem SSE chamada "error" dispara o evento
      // "error" do EventSource, mas como `MessageEvent` (com `data`). Uma queda de rede é um `Event` comum.
      if (e instanceof MessageEvent) this.serverFailed = true;
      this.errors++;
      // CLOSED = o navegador não vai reconectar sozinho (ex.: 503 LIVE_BUSY, servidor lotado).
      if (this.errors >= SSE_MAX_ERRORS || es.readyState === EventSource.CLOSED) {
        this.closeSource();
        this.startPolling();
      }
    };
    // Ping: só avisa que a conexão está viva (zera o contador do `stale`); não traz dados.
    es.addEventListener('ping', () => this.received());
    es.addEventListener('heat', (e) => {
      this.received();
      const dto = JSON.parse((e as MessageEvent<string>).data) as LiveHeatDto;
      this.mergeHeat(dto);
      this.ensureKnown(dto.heat.id);
    });
    es.addEventListener('on-air', (e) => {
      this.received();
      const { heatId } = JSON.parse((e as MessageEvent<string>).data) as { heatId: string | null };
      this.onAirFromStream = true;
      this._onAirHeatId.set(heatId);
      this._event.update((ev) => (ev ? { ...ev, onAirHeatId: heatId } : ev));
      this.ensureKnown(heatId);
    });
    // Oficializou ou reabriu: o resumo do evento (revisões vigentes) mudou. As baterias afetadas chegam
    // pelo próprio stream (`heat`); a geral do dia é a tela que busca, ao ver o aviso.
    // Tempos do Enduro mudaram: só a geral do dia muda, a tela que mostra essa categoria busca de novo.
    es.addEventListener('day', (e) => {
      this.received();
      const change = JSON.parse((e as MessageEvent<string>).data) as OfficialChange;
      this._dayChanged.set({ categoryId: change.categoryId, day: change.day });
    });
    es.addEventListener('official', (e) => {
      this.received();
      const change = JSON.parse((e as MessageEvent<string>).data) as OfficialChange;
      this._officialChanged.set({ categoryId: change.categoryId, day: change.day });
      if (this.eventId !== null) void this.loadEvent(this.eventId);
    });
  }

  /** Chegou uma mensagem do stream: a conexão está viva e funcionando. */
  private received(): void {
    this.touch();
    this.errors = 0;
    this.serverFailed = false;
  }

  private startPolling(): void {
    this.stopPolling();
    this._mode.set('polling');
    this.errors = 0;
    this.serverFailed = false;
    void this.poll();
    this.pollTimer = setInterval(() => void this.poll(), POLL_MS);
    this.retryTimer = setInterval(() => this.openStream(), SSE_RETRY_MS);
  }

  private stopPolling(): void {
    clearInterval(this.pollTimer);
    clearInterval(this.retryTimer);
    this.pollTimer = this.retryTimer = undefined;
  }

  /**
   * Um ciclo do polling: o evento (diz qual bateria está no ar) e as baterias que podem ter mudado: a no ar
   * e as guardadas (as que a tela mostra, ex.: o telão fixado) que mudaram de status ou seguem em prova.
   */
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
      const ids = this.staleHeats(dto.heats, true);
      await this.refreshHeats(dto.onAirHeatId ? [dto.onAirHeatId, ...ids] : ids);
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
    clearInterval(this.refreshTimer);
    this.staleTimer = this.refreshTimer = undefined;
    this.eventId = null;
    this.errors = 0;
    this.serverFailed = false;
  }
}
