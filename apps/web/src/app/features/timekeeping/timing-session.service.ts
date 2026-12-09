import { DestroyRef, Injectable, computed, inject, signal } from '@angular/core';
import { type FinishRule, effectiveTimingEvents, heatStart } from '@mxpro/rules-engine';
import { type HeatPackDto, sameRaceNumber } from '@mxpro/shared';
import { SessionService } from '../../core/auth/session.service';
import { ClockSync } from './storage/clock-sync.service';
import { TimingStore } from './storage/timing-store.service';
import {
  EMPTY_HEAT,
  type HeatEntry,
  type TimingEvent,
  type TimingEventType,
  entryKeyOf,
  numberLabels,
  toHeatEntries,
  toHeatInfo,
} from './timing.model';
import { isFinished, lastUndoable, probableDuplicates, recentPasses, summarizePilots } from './timing-log';

const RECENT_PASSES = 7;

/** Ordem de exibição: horário do toque; em empate, o id (nunca a ordem em que as gravações terminaram). */
const byTime = (a: TimingEvent, b: TimingEvent) => a.deviceTimestamp - b.deviceTimestamp || (a.id < b.id ? -1 : 1);

function sameFinish(a: FinishRule, b: FinishRule): boolean {
  if (a.type === 'FIXED_LAPS' && b.type === 'FIXED_LAPS') return a.laps === b.laps;
  if (a.type === 'TIME_PLUS_LAPS' && b.type === 'TIME_PLUS_LAPS') {
    return a.durationMs === b.durationMs && a.extraLaps === b.extraLaps;
  }
  return false;
}

/**
 * Estado de UMA bateria sendo cronometrada neste aparelho.
 *
 * - `events` é o log append-only: a única coisa que se escreve. Tudo o mais é `computed`.
 * - Registrar algo = gravar o evento no IndexedDB (`TimingStore`) e SÓ ENTÃO atualizar o signal.
 *   Assim a tela nunca mostra um toque que não está guardado no aparelho (docs/arquitetura.md §2.1).
 *
 * Sem `providedIn: 'root'` de propósito: é fornecido pelo componente da tela (`providers: [...]`),
 * então nasce e morre com ela. Em outra bateria, outra instância.
 */
@Injectable()
export class TimingSession {
  private readonly store = inject(TimingStore);
  private readonly clock = inject(ClockSync);
  private readonly auth = inject(SessionService);

  private readonly pack = signal<HeatPackDto | null>(null);
  private deviceId = '';
  /** Largada em gravação: um segundo toque durante a gravação reaproveita a mesma promessa. */
  private startInFlight: Promise<TimingEvent | undefined> | null = null;
  /** Eventos cujo UNDO está sendo gravado (o signal só muda depois do await). */
  private readonly undoing = new Set<string>();

  private readonly _events = signal<readonly TimingEvent[]>([]);
  readonly events = this._events.asReadonly();
  private readonly _storageError = signal(false);
  /** Verdadeiro se o aparelho recusou uma gravação (cota cheia, navegação privada): a tela deve avisar. */
  readonly storageError = this._storageError.asReadonly();
  private readonly _notReady = signal(false);
  /** Verdadeiro se um toque chegou sem bateria aberta ou sem usuário e NÃO foi registrado (a tela deve avisar). */
  readonly notReady = this._notReady.asReadonly();
  /** O relógio já foi alinhado com o servidor nesta sessão? (offset restaurado do disco NÃO conta.) */
  readonly clockSynced = this.clock.synced;

  /** `open()` terminou (pacote e eventos carregados). Antes disso o outbox não mexe na sessão. */
  readonly opened = computed(() => this.pack() !== null);

  readonly heat = computed(() => {
    const pack = this.pack();
    return pack ? toHeatInfo(pack) : EMPTY_HEAT;
  });
  readonly timekeeperName = computed(() => this.auth.user()?.name ?? '');

  /**
   * Cartões da tela: os do pacote + um cartão "Fora da lista" para cada nº lançado fora dele (derivado dos
   * eventos, então sobrevive à recarga da página). Dois tipos de cartão fora da lista:
   * - ainda não identificado: chave `#<nº>` (evento sem inscrição);
   * - identificado pelo servidor (inscrição confirmada que não veio no pacote), ou lançado por outro
   *   aparelho para uma inscrição que não está no nosso pacote: chave = a inscrição, nº do `payload`.
   *   Sem isso o cartão e as voltas sumiriam quando o vínculo chega do servidor.
   */
  readonly entries = computed<HeatEntry[]>(() => {
    const pack = this.pack();
    const base = pack ? toHeatEntries(pack) : [];
    const inPack = new Set(base.map((e) => e.key));
    const offList = new Map<string, HeatEntry>();
    for (const e of this._events()) {
      if (e.type === 'UNDO') continue; // o UNDO só aponta para outro evento: não cria cartão
      const raceNumber = e.payload.raceNumber;
      if (e.registrationId === null && !raceNumber) continue; // evento da bateria toda (largada, bandeirada)
      const key = entryKeyOf(e);
      if (inPack.has(key)) continue;
      const known = offList.get(key);
      if (!known) {
        offList.set(key, { key, registrationId: e.registrationId, raceNumber: raceNumber ?? '?', pilotName: 'Fora da lista', eventCategoryId: null, provisional: true });
      } else if (known.raceNumber === '?' && raceNumber) {
        offList.set(key, { ...known, raceNumber });
      }
    }
    return [...base, ...offList.values()];
  });

  /** Largada que vale (a mais cedo entre as não desfeitas) — função do motor de regras. */
  private readonly startInfo = computed(() => heatStart(this._events()));
  readonly started = computed(() => this.startInfo() !== null);
  readonly startedAt = computed(() => this.startInfo()?.startedAt ?? null);
  /** Outra largada lançada (ex.: segundo aparelho): sinalizada com a diferença, nunca apagada. */
  readonly extraStartWarning = computed<{ diffMs: number } | null>(() => {
    const info = this.startInfo();
    const extraId = info?.extraStartEventIds[0];
    if (!info || !extraId) return null;
    const extra = this._events().find((e) => e.id === extraId);
    return extra ? { diffMs: extra.deviceTimestamp - info.startedAt } : null;
  });

  /**
   * Passagens que parecem a MESMA lançada por dois aparelhos (ADR 0001): a tela avisa e oferece Desfazer
   * na mais nova. Nada é apagado nem bloqueado aqui.
   */
  readonly duplicates = computed(() => {
    const flagged = probableDuplicates(this.entries(), this._events(), (key) => this.minLapMsOf(key));
    return this._events()
      .filter((e) => flagged.has(e.id))
      .map((e) => ({ eventId: e.id, key: entryKeyOf(e), raceNumber: this.raceNumberOf(entryKeyOf(e)) }));
  });

  /** Término da prova (da 1ª categoria). `finishRulesDiffer` avisa se as categorias da bateria divergem. */
  readonly finish = computed(() => this.heat().finish);
  readonly finishRulesDiffer = computed(() => {
    const [first, ...rest] = this.pack()?.categories ?? [];
    return !!first && rest.some((c) => !sameFinish(c.config.finish, first.config.finish));
  });
  readonly defaultPenaltyMs = computed(() => this.pack()?.categories[0]?.config.defaultPenaltyMs ?? 0);

  /** Relógio da tela, atualizado a cada segundo (hora corrigida pelo offset do servidor). */
  readonly now = signal(this.clock.now());

  readonly pilots = computed(() => summarizePilots(this.entries(), this._events(), this.startedAt() ?? 0));
  readonly passes = computed(() =>
    recentPasses(this.entries(), this._events(), this.startedAt() ?? 0, RECENT_PASSES),
  );
  readonly finished = computed(() => isFinished(this._events()));
  /** Há passagem válida? Depois dela a largada não pode mais ser desfeita. */
  readonly hasLap = computed(() => effectiveTimingEvents(this._events()).some((e) => e.type === 'LAP_PASS'));
  readonly canUndo = computed(() => lastUndoable(this._events()) !== undefined);
  /** Cartão da última passagem válida (destacado em laranja). */
  readonly lastPassKey = computed(() => {
    const id = this.passes()[0]?.eventId;
    const event = this._events().find((e) => e.id === id);
    return event ? entryKeyOf(event) : null;
  });
  /** Tempo restante; antes da largada, a duração inteira; sem duração (nº fixo de voltas), nulo. */
  readonly remainingMs = computed(() => {
    const finish = this.finish();
    if (finish?.type !== 'TIME_PLUS_LAPS') return null;
    const startedAt = this.startedAt();
    return startedAt === null ? finish.durationMs : startedAt + finish.durationMs - this.now();
  });

  constructor() {
    const timer = setInterval(() => this.now.set(this.clock.now()), 1000);
    // DestroyRef: avisa quando a tela (dona deste service) é destruída, para parar o relógio.
    inject(DestroyRef).onDestroy(() => clearInterval(timer));
  }

  /** Carrega pacote e eventos do aparelho. Sem pacote baixado, a bateria não abre offline. */
  async open(heatId: string): Promise<'OK' | 'NO_PACK'> {
    const pack = await this.store.getPack(heatId);
    if (!pack) return 'NO_PACK';
    this.deviceId = await this.store.deviceId();
    await this.clock.load();
    this._events.set((await this.store.eventsOf(heatId)).sort(byTime));
    this.pack.set(pack);
    return 'OK';
  }

  /**
   * Conceito: checar o signal e depois gravar (await) deixa uma brecha, porque o signal só muda após a
   * gravação. Um toque duplo passaria na checagem duas vezes. Por isso a largada em andamento fica
   * guardada e o segundo toque recebe a mesma promessa (um único HEAT_START).
   */
  start(): Promise<TimingEvent | undefined> {
    if (this.started()) return Promise.resolve(undefined);
    if (this.startInFlight) return this.startInFlight;
    const configVersionIds = this.pack()?.categories.map((c) => c.configVersionId) ?? [];
    const pending = this.append('HEAT_START', null, { configVersionIds }).finally(() => (this.startInFlight = null));
    this.startInFlight = pending;
    return pending;
  }

  recordLap(key: string): Promise<TimingEvent | undefined> {
    return this.appendFor('LAP_PASS', key);
  }

  /**
   * Piloto que passou mas não está na lista. Se o nº existe na bateria, a passagem vai para ele;
   * senão nasce um cartão provisório (evento sem inscrição, com o nº), que o servidor tenta identificar.
   */
  recordOffListLap(rawNumber: string, at?: number): Promise<TimingEvent | undefined> {
    const raceNumber = rawNumber.trim();
    if (!raceNumber) return Promise.resolve(undefined); // nada digitado: não grava
    // Inclui os cartões "Fora da lista" (provisórios e identificados): o 2º toque no mesmo nº soma no mesmo cartão.
    const known = uniqueRaceNumberMatch(this.entries(), raceNumber);
    if (known) return this.appendFor('LAP_PASS', known.key, {}, at);
    return this.append('LAP_PASS', null, { raceNumber }, at);
  }

  /** Alguma categoria da bateria tem penalidade padrão? Sem nenhuma, a ação Penalidade fica indisponível. */
  readonly canPenalize = computed(() => (this.pack()?.categories ?? []).some((c) => c.config.defaultPenaltyMs > 0));

  /** Penalidade padrão da categoria do piloto. Valor 0 (sem penalidade configurada) não grava: a API recusaria. */
  applyPenalty(key: string): Promise<TimingEvent | undefined> {
    const penaltyMs = this.defaultPenaltyMsOf(key);
    if (penaltyMs <= 0) return Promise.resolve(undefined);
    return this.appendFor('PENALTY', key, { penaltyMs });
  }

  disqualify(key: string): Promise<TimingEvent | undefined> {
    return this.appendFor('DSQ', key, { reason: 'Desclassificação registrada na pista' });
  }

  finishFlag(): Promise<TimingEvent | undefined> {
    return this.append('FINISH_FLAG', null);
  }

  /**
   * Desfaz a última ação deste aparelho. Devolve o evento desfeito, ou undefined se não havia nada (ou a
   * gravação falhou). Dois toques seguidos desfazem as DUAS últimas ações (o alvo em gravação já conta como
   * desfeito), que é o que o cronometrista espera ao tocar duas vezes; nunca dois UNDO do mesmo alvo.
   */
  async undoLast(): Promise<TimingEvent | undefined> {
    const target = lastUndoable(this._events(), this.undoing);
    if (!target) return undefined;
    return (await this.undo(target.id)) ? target : undefined;
  }

  /** Desfaz um evento específico. Gera um UNDO (devolvido); nada é apagado. */
  async undo(eventId: string): Promise<TimingEvent | undefined> {
    const target = this._events().find((e) => e.id === eventId);
    const alreadyUndone = this._events().some((e) => e.type === 'UNDO' && e.payload.undoneEventId === eventId);
    if (!target || target.type === 'UNDO' || alreadyUndone || this.undoing.has(eventId)) return undefined;
    // Largada só se desfaz enquanto não há passagem válida: depois, os tempos dependem do horário dela.
    if (target.type === 'HEAT_START' && this.hasLap()) return undefined;
    this.undoing.add(eventId); // marcado ANTES do await: o segundo toque já enxerga
    try {
      return await this.append('UNDO', target.registrationId, { undoneEventId: eventId, reason: 'Desfeito pelo cronometrista' });
    } finally {
      this.undoing.delete(eventId);
    }
  }

  /** Nº do cartão para os avisos; com nº repetido na bateria, vem o primeiro nome junto (`numberLabels`). */
  raceNumberOf(key: string | null): string {
    return key === null ? '' : (this.entryLabels().get(key) ?? '');
  }
  private readonly entryLabels = computed(() => numberLabels(this.entries()));

  /** Horário corrigido de agora: a tela captura no toque e entrega depois (ex.: teclado do fora da lista). */
  stamp(): number {
    return this.clock.now();
  }

  /** Volta mínima da categoria do piloto; cartão provisório usa a 1ª categoria da bateria. */
  minLapMsOf(key: string): number {
    return this.configOf(key)?.minLapMs ?? 0;
  }

  defaultPenaltyMsOf(key: string): number {
    return this.configOf(key)?.defaultPenaltyMs ?? 0;
  }

  /** Eventos de outros aparelhos (e o eco dos nossos) vindos do servidor; o outbox chama depois de gravá-los no store. */
  mergeRemote(incoming: readonly TimingEvent[]): void {
    this._events.update((list) => {
      const byId = new Map(list.map((e) => [e.id, e]));
      for (const e of incoming) {
        const current = byId.get(e.id);
        byId.set(
          e.id,
          current
            ? { ...current, syncState: 'SYNCED', rejectCode: undefined, registrationId: current.registrationId ?? e.registrationId }
            : { ...e, origin: 'REMOTE', syncState: 'SYNCED' },
        );
      }
      return [...byId.values()].sort(byTime);
    });
  }

  /** O servidor aceitou: só muda o estado de envio dos eventos que já estão na tela. */
  markSynced(ids: readonly string[]): void {
    const set = new Set(ids);
    this._events.update((list) => list.map((e) => (set.has(e.id) ? { ...e, syncState: 'SYNCED', rejectCode: undefined } : e)));
  }

  /** O servidor recusou (ex.: piloto fora da bateria): o evento continua visível, marcado como recusado. */
  markRejected(list: readonly { id: string; code: NonNullable<TimingEvent['rejectCode']> }[]): void {
    const codes = new Map(list.map((r) => [r.id, r.code]));
    this._events.update((events) =>
      events.map((e) => (codes.has(e.id) ? { ...e, syncState: 'REJECTED', rejectCode: codes.get(e.id) } : e)),
    );
  }

  private configOf(key: string) {
    const categories = this.pack()?.categories ?? [];
    const eventCategoryId = this.entries().find((e) => e.key === key)?.eventCategoryId;
    return (categories.find((c) => c.eventCategoryId === eventCategoryId) ?? categories[0])?.config;
  }

  /**
   * Lançamento de um piloto (cartão). Cartão "Fora da lista" leva o nº no `payload` (com ou sem inscrição):
   * é dele que a tela tira o número, já que o pacote não conhece esse piloto.
   */
  private appendFor(type: TimingEventType, key: string, payload: TimingEvent['payload'] = {}, at?: number) {
    const entry = this.entries().find((e) => e.key === key);
    if (!entry) return Promise.resolve(undefined);
    const withNumber = entry.provisional && /^\d+$/.test(entry.raceNumber);
    return this.append(type, entry.registrationId, withNumber ? { ...payload, raceNumber: entry.raceNumber } : payload, at);
  }

  /**
   * Grava o evento no aparelho e só depois o mostra. Conceito: o signal muda DEPOIS do `await`, então
   * "apareceu na tela" significa "está no IndexedDB". Se a gravação falhar, nada aparece e o erro fixo
   * liga. Id e horário são tirados na hora do toque (antes do await): dois toques seguidos têm horários
   * certos mesmo que as gravações terminem fora de ordem, e a lista é ordenada por horário, não por término.
   */
  private async append(
    type: TimingEventType,
    registrationId: string | null,
    payload: TimingEvent['payload'] = {},
    at?: number,
  ): Promise<TimingEvent | undefined> {
    const pack = this.pack();
    const user = this.auth.user();
    if (!pack || !user) {
      this._notReady.set(true); // nunca perder um toque em silêncio
      return undefined;
    }
    const event: TimingEvent = {
      id: crypto.randomUUID(),
      heatId: pack.heat.id,
      registrationId,
      type,
      deviceTimestamp: at ?? this.clock.now(),
      source: 'MANUAL',
      deviceId: this.deviceId,
      createdById: user.id,
      payload,
      syncState: 'PENDING',
      origin: 'LOCAL',
    };
    try {
      await this.store.add(event);
    } catch {
      this._storageError.set(true);
      return undefined;
    }
    this._notReady.set(false); // gravou: o aviso de "toque não registrado" já não vale
    // update() devolve uma lista NOVA (imutável): o signal percebe a mudança e os computed recalculam.
    this._events.update((list) => [...list, event].sort(byTime));
    return event;
  }
}

/**
 * A mesma regra da API: nº exato primeiro; sem nenhum exato, "5" acha o "05" (sameRaceNumber). Só liga se
 * sobrar EXATAMENTE um candidato: com "05" e "005" na bateria, "5" é ambíguo e vira cartão provisório,
 * senão a volta poderia cair no piloto errado (e o servidor a deixaria sem inscrição).
 */
function uniqueRaceNumberMatch(entries: HeatEntry[], typed: string): HeatEntry | undefined {
  const exact = entries.filter((e) => e.raceNumber === typed);
  const candidates = exact.length > 0 ? exact : entries.filter((e) => sameRaceNumber(e.raceNumber, typed));
  return candidates.length === 1 ? candidates[0] : undefined;
}
