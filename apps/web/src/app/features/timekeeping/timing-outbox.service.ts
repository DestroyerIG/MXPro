import { HttpErrorResponse } from '@angular/common/http';
import { DestroyRef, Injectable, computed, effect, inject, signal, untracked } from '@angular/core';
import type { TimingEventDto, TimingEventsPage, TimingSyncResponse, TimingWarning } from '@mxpro/shared';
import { SessionService } from '../../core/auth/session.service';
import { ConnectivityService } from '../../core/connectivity/connectivity.service';
import type { LocalTimingEvent } from './storage/timing-db';
import { TimingStore } from './storage/timing-store.service';
import { TimingApi, toDto } from './sync/timing-api.service';
import { TimingSession } from './timing-session.service';

/** Lote do aparelho (a API aceita até 200; lotes menores = resposta rápida e menos a reenviar). */
const BATCH_SIZE = 50;
/** Ciclo normal: com a tela aberta, envia pendentes e busca os outros aparelhos a cada 5 s. */
const POLL_MS = 5_000;
/** Espera depois de falhas seguidas: 5, 10, 20 e no máximo 30 s. */
const RETRY_STEPS_MS = [5_000, 10_000, 20_000, 30_000];
/** Tamanho da página do GET incremental na API (`PAGE_SIZE` em timing-events.service.ts): página cheia = há mais. */
const REMOTE_PAGE_SIZE = 500;
const UNKNOWN_AUTHOR = 'outro cronometrista';

export function retryDelayMs(failures: number): number {
  if (failures <= 0) return POLL_MS;
  return RETRY_STEPS_MS[Math.min(failures, RETRY_STEPS_MS.length) - 1];
}

const byTime = (a: LocalTimingEvent, b: LocalTimingEvent) => a.deviceTimestamp - b.deviceTimestamp || (a.id < b.id ? -1 : 1);
const userNameKey = (userId: string) => `userName:${userId}`;
const cursorKey = (heatId: string) => `cursor:${heatId}`;

function toRemote(e: TimingEventDto): LocalTimingEvent {
  // `toDto` descarta o `serverReceivedAt` (só serve para auditoria no servidor).
  return { ...toDto(e), origin: 'REMOTE', syncState: 'SYNCED' };
}

/**
 * Fila de envio dos lançamentos ("outbox") e mescla com os outros aparelhos (§5.6 do design).
 *
 * O toque já foi gravado no IndexedDB pela `TimingSession`; aqui só se ENVIA o que está pendente:
 * - dispara ao abrir a bateria, a cada toque, quando a rede volta e a cada 5 s;
 * - lotes de 50 em ordem de horário, um pedido por vez (chamadas durante um envio se juntam a ele);
 * - aceito → SYNCED; recusado → REJECTED (visível, nunca apagado); `WRONG_USER` continua pendente;
 * - rede/5xx/429 → mantém tudo pendente e espera mais a cada falha (até 30 s);
 * - 401 → `needsLogin` (a tela pede para entrar de novo), sem sair da tela de pista;
 * - depois do envio, busca os eventos novos da bateria (outros cronometristas) a partir do cursor salvo.
 *
 * Só começa depois que `session.open()` terminou: assim nada que chegue durante a abertura se perde.
 */
@Injectable()
export class TimingOutbox {
  private readonly session = inject(TimingSession);
  private readonly connectivity = inject(ConnectivityService);
  private readonly store = inject(TimingStore);
  private readonly api = inject(TimingApi);
  private readonly auth = inject(SessionService);

  readonly pendingCount = computed(() => this.session.events().filter((e) => e.syncState === 'PENDING').length);
  readonly rejectedCount = computed(() => this.session.events().filter((e) => e.syncState === 'REJECTED').length);
  readonly online = this.connectivity.online;

  private readonly _waitingForUser = signal<{ name: string; count: number } | null>(null);
  /** Pendentes lançados por outra pessoa neste aparelho: só sobem quando ela entrar de novo. */
  readonly waitingForUser = this._waitingForUser.asReadonly();
  private readonly _needsLogin = signal(false);
  /** A API respondeu 401: a sessão venceu. A fila continua intacta até entrar de novo. */
  readonly needsLogin = this._needsLogin.asReadonly();

  private readonly _syncErrors = signal<readonly HeatSyncError[]>([]);
  /**
   * Baterias cujo envio o servidor recusou por inteiro na última passada (ex.: 404 `HEAT_NOT_FOUND`,
   * 400 no lote). Os eventos dela continuam PENDENTES; as outras baterias seguem normalmente. Para a Task 12 exibir.
   */
  readonly syncErrors = this._syncErrors.asReadonly();

  private readonly _warnings = signal<readonly TimingWarning[]>([]);
  /** Avisos do servidor para a bateria aberta (ex.: `CONFIG_CHANGED`), sem repetição. Só para mostrar. */
  readonly warnings = this._warnings.asReadonly();

  private running: Promise<void> | null = null;
  private again = false;
  private failures = 0;
  private timer?: ReturnType<typeof setTimeout>;
  private destroyed = false;
  /** Recusados como `WRONG_USER` nesta tela: não reenviar a cada ciclo (continuam pendentes no aparelho). */
  private readonly wrongUser = new Set<string>();
  private lastUserId: string | null = null;

  constructor() {
    // effect() roda de novo quando um signal lido muda. `untracked` evita que os signals lidos DENTRO
    // de syncNow virem dependência (senão cada mudança de estado do envio dispararia outro envio).
    effect(() => {
      if (this.session.opened()) untracked(() => void this.syncNow());
    });
    let lastPending = 0;
    effect(() => {
      const pending = this.pendingCount();
      // Toque novo (a fila cresceu): envia já, a menos que esteja esperando depois de uma falha.
      if (pending > lastPending && this.failures === 0) untracked(() => void this.syncNow());
      lastPending = pending;
    });
    let hadNetwork = this.connectivity.networkAvailable();
    effect(() => {
      const network = this.connectivity.networkAvailable();
      if (network && !hadNetwork) {
        this.failures = 0; // a rede voltou: tenta na hora, sem esperar o fim da espera crescente
        untracked(() => void this.syncNow());
      }
      hadNetwork = network;
    });
    // DestroyRef: este service é fornecido pela tela de pista e morre com ela; para o ciclo de 5 s junto.
    // Ao sair, devolve o "servidor alcançável": ninguém mais vai checar, e o resto do app (ex.: telão)
    // não pode ficar preso em offline por causa de uma falha antiga da cronometragem.
    inject(DestroyRef).onDestroy(() => {
      this.destroyed = true;
      clearTimeout(this.timer);
      this.connectivity.reportServer(true);
    });
  }

  /**
   * Envia os pendentes e busca os outros aparelhos agora. Se já há um envio em andamento, não abre
   * outro: pede uma nova passada ao final dele e devolve a mesma promessa.
   */
  syncNow(): Promise<void> {
    if (this.running) {
      this.again = true;
      return this.running;
    }
    const run = (async () => {
      try {
        await this.loop();
      } finally {
        this.running = null;
      }
      // Chamada que chegou depois da última checagem do laço, mas antes de liberar `running`: não se perde.
      if (this.again && !this.destroyed) {
        this.again = false;
        return this.syncNow();
      }
      this.scheduleNext();
    })();
    this.running = run;
    return run;
  }

  private async loop(): Promise<void> {
    do {
      this.again = false;
      if (!(await this.runOnce())) {
        this.again = false; // depois de falha, quem decide a próxima tentativa é a espera crescente
        return;
      }
    } while (this.again && !this.destroyed);
  }

  private scheduleNext(): void {
    clearTimeout(this.timer);
    if (this.destroyed) return;
    this.timer = setTimeout(() => void this.syncNow(), retryDelayMs(this.failures));
  }

  /**
   * Uma passada: envia o que é deste usuário, bateria por bateria (a aberta primeiro), e lê os eventos
   * novos da bateria aberta. Erro de UMA bateria (4xx) não trava as outras; rede/5xx/429/timeout encerram
   * a passada inteira (o servidor está inacessível para todas).
   */
  private async runOnce(): Promise<boolean> {
    const user = this.auth.user();
    if (!this.session.opened() || !user) return true;
    if (user.id !== this.lastUserId) {
      this.wrongUser.clear(); // outra pessoa entrou: o que o servidor recusou antes pode valer agora
      this.lastUserId = user.id;
    }
    let ok = true;
    try {
      // Guarda o nome de quem usa o aparelho: se outra pessoa entrar, o aviso diz de quem são os pendentes.
      // Falha aqui (cota cheia) só perde o nome no aviso: não pode travar o envio nem parecer "offline".
      await this.store.setMeta(userNameKey(user.id), user.name).catch(() => undefined);
      await this.refreshWaiting(user.id).catch(() => undefined); // antes da rede: o aviso aparece também offline
      if (!this.connectivity.networkAvailable()) return true;
      const afterLogin = this._needsLogin();
      const openHeatId = this.session.heat().id;
      const own = (await this.store.allPending())
        .filter((e) => e.createdById === user.id && !this.wrongUser.has(e.id))
        .sort(byTime);
      const groups = [...groupByHeat(own)].sort(([a], [b]) => Number(b === openHeatId) - Number(a === openHeatId));
      const errors: HeatSyncError[] = [];
      for (const [heatId, events] of groups) {
        try {
          for (let i = 0; i < events.length; i += BATCH_SIZE) {
            await this.apply(heatId, await this.api.sendBatch(heatId, events.slice(i, i + BATCH_SIZE)));
          }
        } catch (err) {
          const heatError = asHeatError(heatId, err);
          if (!heatError) throw err;
          errors.push(heatError);
        }
      }
      try {
        await this.pull(openHeatId);
      } catch (err) {
        const heatError = asHeatError(openHeatId, err);
        if (!heatError) throw err;
        errors.push(heatError);
      }
      this._syncErrors.set(errors);
      this.failures = 0;
      this._needsLogin.set(false);
      this.connectivity.reportServer(true);
      if (afterLogin && this.wrongUser.size) {
        // Entrou de novo depois do 401: a sessão pode ser de quem lançou; reenvia os recusados por autor.
        this.wrongUser.clear();
        this.again = true;
      }
    } catch (err) {
      ok = false;
      this.failed(err);
    }
    await this.refreshWaiting(user.id).catch(() => undefined);
    return ok;
  }

  private async apply(heatId: string, res: TimingSyncResponse): Promise<void> {
    const rejected = res.rejected.filter((r) => r.code !== 'WRONG_USER');
    for (const r of res.rejected) if (r.code === 'WRONG_USER') this.wrongUser.add(r.id);
    if (heatId === this.session.heat().id && res.warnings.length) {
      this._warnings.update((list) => [
        ...list,
        ...res.warnings.filter((w) => !list.some((x) => x.code === w.code && x.message === w.message)),
      ]);
    }
    await this.store.markSynced(res.accepted);
    if (rejected.length) await this.store.markRejected(rejected);
    if (heatId === this.session.heat().id) {
      this.session.markSynced(res.accepted);
      if (rejected.length) this.session.markRejected(rejected);
    }
  }

  /** Lê os eventos novos da bateria (de outros aparelhos e o eco dos nossos), página por página. */
  private async pull(heatId: string): Promise<void> {
    if (!heatId) return;
    let cursor = (await this.store.getMeta<string>(cursorKey(heatId))) ?? null;
    for (;;) {
      let page: TimingEventsPage;
      try {
        page = await this.api.eventsSince(heatId, cursor);
      } catch (err) {
        // Cursor que o servidor não reconhece: recomeça do início (putRemote ignora o que já temos).
        if (cursor === null || errorCode(err) !== 'INVALID_CURSOR') throw err;
        cursor = null;
        await this.store.setMeta(cursorKey(heatId), null);
        continue;
      }
      if (page.events.length) {
        const incoming = page.events.map(toRemote);
        await this.store.putRemote(incoming); // nunca sobrescreve o que este aparelho lançou
        this.session.mergeRemote(incoming);
      }
      // Cursor nulo = página vazia: nada novo, mantém o salvo.
      if (page.nextCursor) {
        cursor = page.nextCursor;
        await this.store.setMeta(cursorKey(heatId), cursor);
      }
      if (page.events.length < REMOTE_PAGE_SIZE) return; // página cheia: pede a próxima na hora
    }
  }

  private failed(err: unknown): void {
    // Timeout (TimeoutError do rxjs) ou qualquer erro que não é resposta HTTP conta como "sem resposta".
    const status = err instanceof HttpErrorResponse ? err.status : 0;
    if (status === 401) {
      // O servidor respondeu: está online, só a sessão venceu. Não conta como falha de rede.
      this._needsLogin.set(true);
      this.connectivity.reportServer(true);
      return;
    }
    this.failures += 1;
    // Sem resposta (status 0) ou erro do servidor = offline. 429: o servidor respondeu, mas pediu calma;
    // os eventos continuam pendentes e a próxima tentativa espera mais.
    this.connectivity.reportServer(status !== 0 && status < 500);
  }

  /**
   * Pendentes que este usuário não pode enviar: lançados por outra pessoa no aparelho, ou recusados
   * como `WRONG_USER`. Mostra o autor com mais pendentes (o nome vem do que o aparelho guardou quando
   * essa pessoa usou a tela; sem registro, "outro cronometrista").
   */
  private async refreshWaiting(userId: string): Promise<void> {
    const waiting = (await this.store.allPending()).filter((e) => e.createdById !== userId || this.wrongUser.has(e.id));
    if (!waiting.length) {
      this._waitingForUser.set(null);
      return;
    }
    const byAuthor = new Map<string, number>();
    for (const e of waiting) byAuthor.set(e.createdById, (byAuthor.get(e.createdById) ?? 0) + 1);
    const [authorId, count] = [...byAuthor].reduce((a, b) => (b[1] > a[1] ? b : a));
    const name = (await this.store.getMeta<string>(userNameKey(authorId))) ?? UNKNOWN_AUTHOR;
    this._waitingForUser.set({ name, count });
  }
}

export interface HeatSyncError {
  heatId: string;
  /** Código do erro da API (`{ code }`), ou `HTTP_<status>` se a resposta não trouxe um. */
  code: string;
}

function errorCode(err: unknown): string | null {
  if (!(err instanceof HttpErrorResponse)) return null;
  const body = err.error as { code?: unknown } | null;
  return typeof body?.code === 'string' ? body.code : `HTTP_${err.status}`;
}

/** 4xx que é problema daquela bateria (não de rede nem de sessão): vira erro da bateria, não falha geral. */
function asHeatError(heatId: string, err: unknown): HeatSyncError | null {
  if (!(err instanceof HttpErrorResponse)) return null;
  const { status } = err;
  if (status < 400 || status >= 500 || status === 401 || status === 429) return null;
  return { heatId, code: errorCode(err)! };
}

function groupByHeat(events: readonly LocalTimingEvent[]): Map<string, LocalTimingEvent[]> {
  const groups = new Map<string, LocalTimingEvent[]>();
  for (const e of events) groups.set(e.heatId, [...(groups.get(e.heatId) ?? []), e]);
  return groups;
}
