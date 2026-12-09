import type { PrismaClient } from '@mxpro/db';
import { MOTOCROSS_TEMPLATE, type TimingEventInput } from '@mxpro/rules-engine';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { AppDeps } from '../src/app.ts';
import type * as liveHeatService from '../src/live/live-heat.service.ts';
import { EventEmitter } from 'node:events';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { LiveEventDto, LiveHeatDto } from '@mxpro/shared';
import { type LiveHub, type LiveSend, createLiveHub } from '../src/live/live-bus.ts';
import { computeLiveHeat } from '../src/live/live-heat.service.ts';
import { streamLiveEvent } from '../src/live/live-stream.ts';
import { actingAs, createUser, integrationApp, resetDb, testDb } from './db-helpers.ts';

/** Stream SSE do ao vivo (fase 6a, spec §5.3): estado ao conectar, empurrão a cada lote, coalescência, ping e limites. */

// Espião no cálculo da bateria: conta quantas vezes o barramento recalcula (coalescência).
vi.mock('../src/live/live-heat.service.ts', async (importOriginal) => {
  const mod = await importOriginal<typeof liveHeatService>();
  return { ...mod, computeLiveHeat: vi.fn(mod.computeLiveHeat) };
});

let db: PrismaClient;
let app: Awaited<ReturnType<typeof integrationApp>> | undefined;
let base = '';
let seq = 0;
let pilots = 0;
const now = new Date('2027-03-13T15:00:00Z');
const T0 = Date.parse('2027-03-13T15:00:00Z');
const streams: Stream[] = [];

beforeAll(() => {
  db = testDb();
});
afterAll(async () => {
  await db.$disconnect();
});
afterEach(async () => {
  await Promise.all(streams.splice(0).map((s) => s.close()));
  await app?.close();
  app = undefined;
});

const uuid = () => `019a8f00-0000-7000-8000-${String(++seq).padStart(12, '0')}`;

async function start(liveOptions: AppDeps['liveOptions'] = { coalesceMs: 50, pingMs: 200 }) {
  await resetDb(db);
  app = await integrationApp(db, {}, { now: () => now, liveOptions });
  await app.listen({ port: 0, host: '127.0.0.1' });
  const addr = app.server.address();
  base = `http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}`;
  return app;
}

interface SseMessage {
  retry?: number;
  comment?: string;
  event?: string;
  data?: any; // eslint-disable-line @typescript-eslint/no-explicit-any
}

interface Stream {
  status: number;
  body: string;
  messages: SseMessage[];
  waitFor(pred: (m: SseMessage) => boolean, timeoutMs?: number): Promise<SseMessage>;
  close(): Promise<void>;
}

function parseBlock(block: string): SseMessage {
  const msg: SseMessage = {};
  for (const line of block.split('\n')) {
    if (line.startsWith(':')) msg.comment = line.slice(1).trim();
    else if (line.startsWith('retry: ')) msg.retry = Number(line.slice(7));
    else if (line.startsWith('event: ')) msg.event = line.slice(7);
    else if (line.startsWith('data: ')) msg.data = JSON.parse(line.slice(6));
  }
  return msg;
}

/** Abre o stream e lê em segundo plano. `waitFor` espera a mensagem chegar (com prazo), sem sleep fixo. */
async function openStream(path: string): Promise<Stream> {
  const ac = new AbortController();
  const res = await fetch(`${base}${path}`, { signal: ac.signal });
  const messages: SseMessage[] = [];
  let wake: () => void = () => undefined;
  let ended = false;
  if (!res.headers.get('content-type')?.startsWith('text/event-stream')) {
    const body = await res.text();
    return { status: res.status, body, messages, waitFor: () => Promise.reject(new Error('sem stream')), close: async () => undefined };
  }
  const reader = res.body!.getReader();
  const decoder = new TextDecoder();
  const pump = (async () => {
    let buffer = '';
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        let i: number;
        while ((i = buffer.indexOf('\n\n')) >= 0) {
          messages.push(parseBlock(buffer.slice(0, i)));
          buffer = buffer.slice(i + 2);
        }
        wake();
      }
    } catch {
      // abortado pelo teste
    } finally {
      ended = true;
      wake();
    }
  })();

  const stream: Stream = {
    status: res.status,
    body: '',
    messages,
    async waitFor(pred, timeoutMs = 10_000) {
      const deadline = Date.now() + timeoutMs;
      for (;;) {
        const found = messages.find(pred);
        if (found) return found;
        if (ended) throw new Error('stream terminou sem a mensagem esperada');
        const left = deadline - Date.now();
        if (left <= 0) throw new Error(`prazo esgotado; recebidas: ${JSON.stringify(messages.map((m) => m.event ?? m.comment ?? m.retry))}`);
        await new Promise<void>((resolve) => {
          const t = setTimeout(resolve, left);
          wake = () => {
            clearTimeout(t);
            resolve();
          };
        });
      }
    },
    async close() {
      ac.abort();
      await pump;
    },
  };
  streams.push(stream);
  return stream;
}

async function setup(opts: { status?: 'PUBLISHED' | 'DRAFT' } = {}) {
  const org = await actingAs(app!, db, 'ORGANIZER');
  const tk = await actingAs(app!, db, 'TIMEKEEPER');
  const tkId = (await db.user.findFirstOrThrow({ where: { role: 'TIMEKEEPER' } })).id;
  const ev = (await org('POST', '/api/events', { name: 'Etapa 2', startDate: '2027-03-13', endDate: '2027-03-13', venue: 'Pista', city: 'Lages', state: 'SC' })).json();
  await db.event.update({ where: { id: ev.id }, data: { status: opts.status ?? 'PUBLISHED' } });
  const cat = (await org('POST', '/api/categories', { name: 'MX2' })).json();
  const ec = (await org('POST', `/api/events/${ev.id}/categories`, { categoryId: cat.id, modality: 'MOTOCROSS', entryFeeCents: 15000 })).json();
  await org('PUT', `/api/events/${ev.id}/categories/${ec.id}/rules`, { config: MOTOCROSS_TEMPLATE });
  const v1 = await db.raceConfigVersion.findFirstOrThrow({ where: { eventCategoryId: ec.id } });
  const reg = async (raceNumber: string, name: string) => {
    const pilot = await createUser(db, { email: `piloto${++pilots}@mxpro.test`, role: 'PILOT', name });
    return db.registration.create({
      data: { eventId: ev.id, eventCategoryId: ec.id, pilotId: pilot.id, raceNumber, bike: 'Honda', team: null, entryFeeCents: 15000, status: 'CONFIRMED', confirmedAt: now },
    });
  };
  const a = await reg('14', 'Ricardo Martins');
  const b = await reg('22', 'Bruno Costa');
  const heat = async (name: string) => {
    const h = (await org('POST', `/api/events/${ev.id}/heats`, { name, eventCategoryIds: [ec.id] })).json();
    await db.gridPosition.createMany({
      data: [
        { heatId: h.id, registrationId: a.id, position: 1 },
        { heatId: h.id, registrationId: b.id, position: 2 },
      ],
    });
    return h as { id: string };
  };
  const event = (heatId: string, type: TimingEventInput['type'], at: number, registrationId: string | null, payload: object = {}) => ({
    id: uuid(),
    heatId,
    registrationId,
    type,
    deviceTimestamp: at,
    source: 'MANUAL',
    deviceId: 'tablet-1',
    createdById: tkId,
    payload,
  });
  /** Lote do cronometrista pela rota real (é ela que avisa o barramento). */
  const post = async (heatId: string, events: object[]) => {
    const res = await tk('POST', `/api/timekeeping/heats/${heatId}/events`, { events });
    expect(res.statusCode).toBe(200);
    return res;
  };
  const startHeat = (heatId: string, at: number) => post(heatId, [event(heatId, 'HEAT_START', at, null, { configVersionIds: [v1.id] })]);
  return { ev, a, b, heat, event, post, startHeat, streamUrl: `/api/public/live/events/${ev.id}/stream` };
}

const lapsOf = (dto: { categories: { rows: { raceNumber: string; laps: number }[] }[] }, raceNumber: string) =>
  dto.categories[0]?.rows.find((r) => r.raceNumber === raceNumber)?.laps;

describe('GET /api/public/live/events/:eventId/stream', () => {
  it('ao conectar: cabeçalhos SSE, retry: 3000 e o estado da bateria no ar', async () => {
    await start();
    const s = await setup();
    const h1 = await s.heat('Bateria 1');
    await s.startHeat(h1.id, T0);

    const res = await fetch(`${base}${s.streamUrl}`);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('text/event-stream; charset=utf-8');
    expect(res.headers.get('cache-control')).toBe('no-cache');
    expect(res.headers.get('connection')).toBe('keep-alive');
    expect(res.headers.get('x-accel-buffering')).toBe('no');
    await res.body?.cancel();

    const stream = await openStream(s.streamUrl);
    const first = await stream.waitFor(() => true);
    expect(first).toEqual({ retry: 3000 });
    const heat = await stream.waitFor((m) => m.event === 'heat');
    expect(heat.data.heat).toMatchObject({ id: h1.id, status: 'IN_PROGRESS' });
    expect(heat.data.version).toBeGreaterThanOrEqual(now.getTime()); // semeada pelo relógio
  });

  it('ao conectar manda event: on-air com a bateria no ar (quem reconecta recupera a troca perdida)', async () => {
    await start();
    const s = await setup();
    const h1 = await s.heat('Bateria 1');
    await s.startHeat(h1.id, T0);
    const stream = await openStream(s.streamUrl);
    const onAir = await stream.waitFor((m) => m.event === 'on-air');
    expect(onAir.data).toEqual({ heatId: h1.id });
  });

  it('ao conectar sem bateria no ar manda event: on-air com heatId null', async () => {
    await start();
    const s = await setup();
    const stream = await openStream(s.streamUrl);
    const onAir = await stream.waitFor((m) => m.event === 'on-air');
    expect(onAir.data).toEqual({ heatId: null });
    expect(stream.messages.some((m) => m.event === 'heat')).toBe(false);
  });

  it('depois de um lote da pista chega um event: heat com versão maior e a volta nova', async () => {
    await start();
    const s = await setup();
    const h1 = await s.heat('Bateria 1');
    await s.startHeat(h1.id, T0);
    const stream = await openStream(s.streamUrl);
    const initial = (await stream.waitFor((m) => m.event === 'heat')).data;
    expect(lapsOf(initial, '14')).toBe(0);

    await s.post(h1.id, [s.event(h1.id, 'LAP_PASS', T0 + 60_000, s.a.id)]);
    // O recálculo da largada pode chegar repetido logo depois de conectar (foto + push); a volta vem numa versão maior.
    const next = await stream.waitFor((m) => m.event === 'heat' && lapsOf(m.data, '14') === 1);
    expect(next.data.version).toBeGreaterThan(initial.version);
    expect(next.data.categories[0].rows[0]).toMatchObject({ raceNumber: '14', laps: 1, lastLapMs: 60_000 });
  });

  it('20 lotes em sequência dentro da janela: no máximo 2 recálculos e 2 mensagens', async () => {
    // Janela larga: a máquina lenta precisa caber os 20 POSTs dentro dela.
    await start({ coalesceMs: 2000, pingMs: 60_000 });
    const s = await setup();
    const h1 = await s.heat('Bateria 1');
    await s.startHeat(h1.id, T0);
    const stream = await openStream(s.streamUrl);
    const initial = (await stream.waitFor((m) => m.event === 'heat')).data;
    vi.mocked(computeLiveHeat).mockClear();

    for (let i = 1; i <= 20; i++) await s.post(h1.id, [s.event(h1.id, 'LAP_PASS', T0 + i * 50_000, s.a.id)]);
    await stream.waitFor((m) => m.event === 'heat' && lapsOf(m.data, '14') === 20);

    const pushed = stream.messages.filter((m) => m.event === 'heat' && m.data.heat.id === h1.id && m.data.version > initial.version);
    expect(pushed.length).toBeGreaterThanOrEqual(1);
    expect(pushed.length).toBeLessThanOrEqual(2);
    expect(vi.mocked(computeLiveHeat).mock.calls.length).toBeLessThanOrEqual(2);
  });

  it('envia event: ping periodicamente (evento nomeado: o EventSource do navegador vê, um comentário não)', async () => {
    await start();
    const s = await setup();
    const stream = await openStream(s.streamUrl);
    const ping = await stream.waitFor((m) => m.event === 'ping');
    expect(ping.data).toEqual({});
    expect(stream.messages.some((m) => m.comment !== undefined)).toBe(false);
  });

  it('a largada de outra bateria gera event: on-air', async () => {
    await start();
    const s = await setup();
    const h1 = await s.heat('Bateria 1');
    const h2 = await s.heat('Bateria 2');
    await s.startHeat(h1.id, T0);
    const stream = await openStream(s.streamUrl);
    await stream.waitFor((m) => m.event === 'heat' && m.data.heat.id === h1.id);

    await s.startHeat(h2.id, T0 + 3_600_000);
    const onAir = await stream.waitFor((m) => m.event === 'on-air' && m.data.heatId !== h1.id);
    expect(onAir.data).toEqual({ heatId: h2.id });
  });

  it('acima de maxConnections responde 503 LIVE_BUSY', async () => {
    await start({ coalesceMs: 50, pingMs: 200, maxConnections: 1 });
    const s = await setup();
    const first = await openStream(s.streamUrl);
    await first.waitFor((m) => m.retry === 3000);
    const second = await openStream(s.streamUrl);
    expect(second.status).toBe(503);
    expect(JSON.parse(second.body).code).toBe('LIVE_BUSY');
  });

  it('bateria inexistente não deixa versão guardada (entrada pública não cresce memória)', async () => {
    const a = await start();
    const s = await setup();
    const h1 = await s.heat('Bateria 1');
    const res = await a.inject({ method: 'GET', url: `/api/public/live/heats/${uuid()}` });
    expect(res.statusCode).toBe(404);
    expect(a.live.trackedHeats()).toBe(0);
    // Bateria real continua numerada.
    expect((await a.inject({ method: 'GET', url: `/api/public/live/heats/${h1.id}` })).json().version).toBe(now.getTime());
    expect(a.live.trackedHeats()).toBe(1);
  });

  it('depois de reiniciar a API, a versão da mesma bateria continua maior que a anterior', async () => {
    await start();
    const s = await setup();
    const h1 = await s.heat('Bateria 1');
    const log = { error: () => undefined, warn: () => undefined };
    // Hub "antes do reinício": várias recomputações fazem a versão passar do valor do relógio.
    const before = createLiveHub({ db, now: () => now, log, cacheTtlMs: 0 });
    let last = 0;
    for (let i = 0; i < 3; i++) last = (await before.getHeat(h1.id))!.version;
    before.close();
    expect(last).toBe(now.getTime() + 2);

    // Hub novo (memória vazia), um minuto depois: a numeração não volta para trás.
    const after = createLiveHub({ db, now: () => new Date(now.getTime() + 60_000), log, cacheTtlMs: 0 });
    const first = (await after.getHeat(h1.id))!.version;
    after.close();
    expect(first).toBeGreaterThan(last);
  });

  it('fechar o cliente remove o assinante (o contador volta a 0)', async () => {
    const a = await start();
    const s = await setup();
    const stream = await openStream(s.streamUrl);
    await stream.waitFor((m) => m.retry === 3000);
    expect(a.live.connections()).toBe(1);
    await stream.close();
    await vi.waitFor(() => expect(a.live.connections()).toBe(0), { timeout: 5000, interval: 20 });
  });

  it('evento em rascunho responde 404', async () => {
    await start();
    const s = await setup({ status: 'DRAFT' });
    const stream = await openStream(s.streamUrl);
    expect(stream.status).toBe(404);
    expect(JSON.parse(stream.body).code).toBe('EVENT_NOT_FOUND');
  });
});

/**
 * Ordem do conectar com um hub falso: assina ANTES de tirar a foto, senão uma troca de bateria publicada entre a
 * foto e a inscrição se perderia; e um `on-air` ao vivo que chega durante a foto não é sobrescrito pela foto velha.
 */
describe('streamLiveEvent: assina antes da foto', () => {
  const eventDto = (onAirHeatId: string | null) => ({ id: 'ev', onAirHeatId }) as LiveEventDto;
  const heatDto = (id: string) => ({ heat: { id }, version: 1 }) as LiveHeatDto;

  function fakeConnection() {
    const raw = Object.assign(new EventEmitter(), {
      destroyed: false,
      writableEnded: false,
      writableLength: 0,
      socket: { destroyed: false },
      chunks: [] as string[],
      writeHead: () => undefined,
      write(chunk: string) {
        raw.chunks.push(chunk);
        return true;
      },
      end: () => {
        raw.writableEnded = true;
      },
      destroy: () => undefined,
    });
    const reply = { raw, hijack: () => undefined, getHeaders: () => ({}) } as unknown as FastifyReply;
    const request = { raw: new EventEmitter() } as unknown as FastifyRequest;
    /** "nome json" de cada mensagem SSE escrita (sem o `retry`). */
    const events = () =>
      raw.chunks
        .filter((c) => c.startsWith('event: '))
        .map((c) => {
          const [event = '', data = ''] = c.split('\n');
          return `${event.slice(7)} ${data.slice(6)}`;
        });
    return { raw, reply, request, events };
  }

  function fakeHub(over: Partial<LiveHub> & { onSubscribe?: (send: LiveSend) => void }): { hub: LiveHub; calls: string[] } {
    const calls: string[] = [];
    const hub: LiveHub = {
      pingMs: 60_000,
      notifyHeatChanged: () => undefined,
      getDay: async () => null,
      publishOfficial: () => undefined,
      publishDayChanged: () => undefined,
      forgetEvent: () => undefined,
      isFull: () => false,
      connections: () => 0,
      trackedHeats: () => 0,
      close: () => undefined,
      ...over,
      getEvent: async (id) => {
        calls.push('getEvent');
        return over.getEvent ? over.getEvent(id) : eventDto('h1');
      },
      getHeat: async (id) => {
        calls.push('getHeat');
        return over.getHeat ? over.getHeat(id) : heatDto(id);
      },
      subscribe: (_eventId, send) => {
        calls.push('subscribe');
        over.onSubscribe?.(send);
        return () => undefined;
      },
    };
    return { hub, calls };
  }

  it('a foto (evento e bateria no ar) é tirada depois de assinar', async () => {
    const { hub, calls } = fakeHub({});
    const c = fakeConnection();
    await streamLiveEvent(hub, 'ev', c.request, c.reply);
    const subscribed = calls.indexOf('subscribe');
    expect(subscribed).toBeGreaterThanOrEqual(0);
    expect(calls.lastIndexOf('getEvent')).toBeGreaterThan(subscribed);
    expect(calls.lastIndexOf('getHeat')).toBeGreaterThan(subscribed);
    expect(c.events()).toEqual(['on-air {"heatId":"h1"}', 'heat {"heat":{"id":"h1"},"version":1}']);
    c.raw.emit('close');
  });

  it('um on-air ao vivo que chega durante a foto não é sobrescrito pela foto velha', async () => {
    let send: LiveSend = () => undefined;
    const { hub } = fakeHub({
      onSubscribe: (s) => (send = s),
      getHeat: async (id) => {
        send('on-air', { heatId: 'h2' }); // a troca chega enquanto a foto é tirada
        return heatDto(id);
      },
    });
    const c = fakeConnection();
    await streamLiveEvent(hub, 'ev', c.request, c.reply);
    const onAirs = c.events().filter((e) => e.startsWith('on-air'));
    expect(onAirs).toEqual(['on-air {"heatId":"h2"}']);
    c.raw.emit('close');
  });

  it('foto inicial que falha depois do 200: escreve event: error SNAPSHOT_FAILED e fecha', async () => {
    const { hub } = fakeHub({
      getHeat: async () => {
        throw new Error('banco fora');
      },
    });
    const c = fakeConnection();
    (c.request as unknown as { log: object }).log = { error: () => undefined };
    await streamLiveEvent(hub, 'ev', c.request, c.reply);
    expect(c.events()).toEqual(['error {"code":"SNAPSHOT_FAILED"}']);
    expect(c.raw.writableEnded).toBe(true);
  });
});
