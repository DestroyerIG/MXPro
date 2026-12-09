import type { PrismaClient } from '@mxpro/db';
import type { LiveDayDto, LiveEventDto, LiveHeatDto } from '@mxpro/shared';
import { LiveCache } from './live-cache.ts';
import { computeLiveDay } from './live-day.service.ts';
import { computeLiveEvent } from './live-event.service.ts';
import { type LiveLogger, computeLiveHeat } from './live-heat.service.ts';

/**
 * Barramento do ao vivo (spec §5.1 e §5.3), em memória (API single-instance): guarda a classificação em cache,
 * recalcula UMA vez por rajada de lotes da pista (coalescência) e empurra o resultado para quem assiste o evento.
 * Só lê `timing_events`; nunca grava.
 */

export type LiveStreamEvent = 'heat' | 'on-air' | 'official' | 'day';
export type LiveSend = (event: LiveStreamEvent, data: unknown) => void;

export interface LiveHubOptions {
  /** Janela de coalescência: vários lotes da mesma bateria dentro dela = um recálculo. */
  coalesceMs?: number;
  /** Intervalo do `event: ping` do SSE (mantém a conexão e os proxies abertos; o front mede o silêncio por ele). */
  pingMs?: number;
  /** Teto GLOBAL de streams abertos (não há limite por IP: na pista muita gente sai pelo mesmo IP). */
  maxConnections?: number;
  /** Validade do cache para o que muda fora da pista (grid, patrocinadores, publicação). */
  cacheTtlMs?: number;
}

export interface LiveHubDeps extends LiveHubOptions {
  db: PrismaClient;
  now: () => Date;
  log: LiveLogger;
}

export interface LiveHub {
  readonly pingMs: number;
  /** Chamado depois de um lote aceito. Não espera nada e nunca lança. */
  notifyHeatChanged(heatId: string): void;
  getHeat(heatId: string): Promise<LiveHeatDto | null>;
  getEvent(eventId: string): Promise<LiveEventDto | null>;
  getDay(eventId: string, categoryId: string, day: string): Promise<LiveDayDto | null>;
  /**
   * A categoria no dia foi oficializada ou reaberta (spec §5.5): limpa o cache do resumo e dos dias do evento
   * (o próximo GET já serve o valor novo) e manda `official` `{ categoryId, day }` para quem assiste.
   * `categoryId` é o do catálogo, como nas rotas públicas. As baterias do snapshot (`heatIds`) saem do cache e
   * são recalculadas: a tabela delas passa a mostrar (ou deixa de mostrar) o congelado. Nunca lança.
   */
  publishOfficial(eventId: string, categoryId: string, day: string, heatIds: readonly string[]): void;
  /**
   * A classificação da categoria no dia mudou fora da pista (tempos do Enduro digitados, grid de largada do
   * Enduro): limpa o cache dos dias do evento e manda `day` `{ categoryId, day }` para quem assiste, que busca
   * a geral de novo. `categoryId` é o do catálogo. Nunca lança.
   */
  publishDayChanged(eventId: string, categoryId: string, day: string): void;
  /**
   * O evento foi excluído (ADR 0011): tira do cache o evento, os dias e as baterias dele, esquece as versões e
   * encerra os streams abertos (a reconexão recebe 404). Nunca lança.
   */
  forgetEvent(eventId: string, heatIds: readonly string[]): void;
  /** Assina o evento. `end` é chamado se o hub fechar (desligamento da API). Devolve a função que desinscreve. */
  subscribe(eventId: string, send: LiveSend, end?: () => void): () => void;
  /** true quando já há `maxConnections` streams abertos. */
  isFull(): boolean;
  connections(): number;
  /** Quantas baterias têm versão guardada (só baterias públicas existentes). */
  trackedHeats(): number;
  close(): void;
}

interface Subscriber {
  send: LiveSend;
  end?: () => void;
}

const DEFAULT_CACHE_TTL_MS = 2000; // igual ao `max-age=2` das rotas públicas

export function createLiveHub(deps: LiveHubDeps): LiveHub {
  const { db, now, log, coalesceMs = 250, pingMs = 20_000, maxConnections = 2000, cacheTtlMs = DEFAULT_CACHE_TTL_MS } = deps;

  const heatCache = new LiveCache<LiveHeatDto | null>(cacheTtlMs);
  const eventCache = new LiveCache<LiveEventDto | null>(cacheTtlMs);
  const dayCache = new LiveCache<LiveDayDto | null>(cacheTtlMs);

  /** Versão por bateria: sobe a cada recálculo, nunca abaixo do relógio (o front ignora mensagem mais velha). */
  const versions = new Map<string, number>();
  const heatEvent = new Map<string, string>();
  const subscribers = new Map<string, Set<Subscriber>>();
  /** Última bateria "no ar" conhecida por evento. */
  const onAir = new Map<string, string | null>();
  const timers = new Map<string, NodeJS.Timeout>();
  const running = new Set<string>();
  const dirty = new Set<string>();
  let total = 0;
  let closed = false;

  const getHeat = (heatId: string) =>
    heatCache.get(heatId, async () => {
      const previous = versions.get(heatId);
      // O relógio semeia a versão: as versões ficam só na memória, então depois de reiniciar a API um contador
      // recomeçaria em 1 e o front (que ignora versão menor ou igual) descartaria tudo até alcançar a antiga.
      const version = Math.max((previous ?? 0) + 1, now().getTime());
      versions.set(heatId, version);
      const dto = await computeLiveHeat(db, heatId, version, now(), log);
      if (dto) heatEvent.set(heatId, dto.heat.eventId);
      // O id vem da URL pública: bateria inexistente/não pública não pode deixar entrada para sempre.
      // Só apaga se foi a 1ª vez (bateria que já teve versão mantém a numeração crescente).
      else if (previous === undefined && versions.get(heatId) === version) versions.delete(heatId);
      return dto;
    });

  const getEvent = (eventId: string) =>
    eventCache.get(eventId, async () => {
      const dto = await computeLiveEvent(db, eventId, now(), (id) => versions.get(id) ?? 0);
      // Referência para detectar a troca de bateria no ar (comparada em `recompute`).
      if (dto && !onAir.has(eventId)) onAir.set(eventId, dto.onAirHeatId);
      return dto;
    });

  const getDay = (eventId: string, categoryId: string, day: string) =>
    dayCache.get(`${eventId}|${categoryId}|${day}`, () => computeLiveDay(db, eventId, categoryId, day, now(), log));

  const publish = (eventId: string, event: LiveStreamEvent, data: unknown) => {
    for (const sub of subscribers.get(eventId) ?? []) {
      try {
        sub.send(event, data);
      } catch (err) {
        log.error({ err, eventId }, 'ao vivo: falha ao enviar para um assinante');
      }
    }
  };

  async function recompute(heatId: string): Promise<void> {
    const eventId = heatEvent.get(heatId) ?? (await db.heat.findUnique({ where: { id: heatId }, select: { eventId: true } }))?.eventId;
    heatCache.delete(heatId);
    if (!eventId || closed) return;
    heatEvent.set(heatId, eventId);
    // Lida ANTES de invalidar: o recálculo do evento logo abaixo grava a referência nova se ela faltar.
    const previous = onAir.get(eventId);
    eventCache.delete(eventId);
    dayCache.deleteWhere((key) => key.startsWith(`${eventId}|`));

    // Ninguém assistindo: só invalida; o próximo GET recalcula sob demanda.
    if (!subscribers.get(eventId)?.size) {
      onAir.delete(eventId);
      return;
    }
    const heat = await getHeat(heatId);
    if (closed) return;
    if (heat) publish(eventId, 'heat', heat);

    const event = await getEvent(eventId);
    if (closed || !event) return;
    onAir.set(eventId, event.onAirHeatId);
    // Referência desconhecida (perdida numa corrida com quem acabou de conectar) conta como diferente:
    // um `on-air` repetido é inofensivo para o cliente; um perdido deixaria o telão na bateria errada.
    if (previous !== event.onAirHeatId) publish(eventId, 'on-air', { heatId: event.onAirHeatId });
  }

  function schedule(heatId: string): void {
    timers.set(
      heatId,
      setTimeout(() => {
        timers.delete(heatId);
        running.add(heatId);
        recompute(heatId)
          .catch((err: unknown) => log.error({ err, heatId }, 'ao vivo: falha ao recalcular a bateria'))
          .finally(() => {
            running.delete(heatId);
            // Lote que chegou durante o cálculo: mais uma rodada (sempre uma por vez por bateria).
            if (dirty.delete(heatId) && !closed) schedule(heatId);
          });
      }, coalesceMs),
    );
  }

  function notifyHeatChanged(heatId: string): void {
    try {
      // Sobe a versão JÁ, não só no recálculo (que pode nem acontecer sem ninguém assistindo): quem faz polling do
      // resumo do evento vê a bateria mudar, mesmo uma bateria FINISHED corrigida pelo painel. O resumo em cache
      // (TTL de 2 s) também sai, para não esconder a versão nova.
      if (!closed) {
        versions.set(heatId, Math.max((versions.get(heatId) ?? 0) + 1, now().getTime()));
        eventCache.clear();
      }
      if (closed || timers.has(heatId)) return; // já agendado: a mesma rodada cobre este lote
      if (running.has(heatId)) {
        dirty.add(heatId);
        return;
      }
      schedule(heatId);
    } catch (err) {
      log.error({ err, heatId }, 'ao vivo: falha ao agendar o recálculo');
    }
  }

  return {
    pingMs,
    notifyHeatChanged,
    getHeat,
    getEvent,
    getDay,
    publishOfficial(eventId, categoryId, day, heatIds) {
      try {
        if (closed) return;
        eventCache.delete(eventId);
        dayCache.deleteWhere((key) => key.startsWith(`${eventId}|`));
        for (const heatId of heatIds) heatCache.delete(heatId);
        publish(eventId, 'official', { categoryId, day });
        // Mesmo caminho de um lote da pista: quem assiste recebe a tabela nova da bateria.
        for (const heatId of heatIds) notifyHeatChanged(heatId);
      } catch (err) {
        log.error({ err, eventId }, 'ao vivo: falha ao publicar o resultado oficial');
      }
    },
    publishDayChanged(eventId, categoryId, day) {
      try {
        if (closed) return;
        dayCache.deleteWhere((key) => key.startsWith(`${eventId}|`));
        publish(eventId, 'day', { categoryId, day });
      } catch (err) {
        log.error({ err, eventId }, 'ao vivo: falha ao publicar a mudança do dia');
      }
    },
    forgetEvent(eventId, heatIds) {
      try {
        eventCache.delete(eventId);
        dayCache.deleteWhere((key) => key.startsWith(`${eventId}|`));
        onAir.delete(eventId);
        for (const heatId of heatIds) {
          heatCache.delete(heatId);
          versions.delete(heatId);
          heatEvent.delete(heatId);
          dirty.delete(heatId);
          clearTimeout(timers.get(heatId));
          timers.delete(heatId);
        }
        for (const sub of [...(subscribers.get(eventId) ?? [])]) sub.end?.();
      } catch (err) {
        log.error({ err, eventId }, 'ao vivo: falha ao esquecer o evento excluído');
      }
    },
    subscribe(eventId, send, end) {
      const sub: Subscriber = { send, end };
      const set = subscribers.get(eventId) ?? new Set<Subscriber>();
      set.add(sub);
      subscribers.set(eventId, set);
      total++;
      let done = false;
      return () => {
        if (done) return; // desinscrever duas vezes não pode descontar duas
        done = true;
        total--;
        set.delete(sub);
        if (set.size === 0) subscribers.delete(eventId);
      };
    },
    isFull: () => total >= maxConnections,
    connections: () => total,
    trackedHeats: () => versions.size,
    close() {
      closed = true;
      for (const t of timers.values()) clearTimeout(t);
      timers.clear();
      dirty.clear();
      for (const set of [...subscribers.values()]) for (const sub of [...set]) sub.end?.();
      subscribers.clear();
      heatCache.clear();
      eventCache.clear();
      dayCache.clear();
    },
  };
}
