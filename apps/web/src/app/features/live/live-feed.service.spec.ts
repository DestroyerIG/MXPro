import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { LIVE_API_URL } from './live-api';
import { LiveFeed, POLL_MS, SSE_RETRY_MS, STALE_MS } from './live-feed.service';
import { withMovement } from './live.model';
import { FakeEventSource, TEST_EVENT_ID, liveEvent, liveHeat, liveRow } from './live.testing';

const EVENT_ID = TEST_EVENT_ID;
const EVENT_URL = `${LIVE_API_URL}/events/${EVENT_ID}`;
const event = liveEvent;
const row = liveRow;
const heat = (id: string, version: number, leaderLaps = 3) => liveHeat(id, version, { leaderLaps });

describe('LiveFeed', () => {
  let http: HttpTestingController;

  /** Cria o feed, conecta e responde o GET inicial do evento. */
  async function connect(onAir: string | null = 'h1') {
    TestBed.configureTestingModule({ providers: [LiveFeed, provideHttpClient(), provideHttpClientTesting()] });
    http = TestBed.inject(HttpTestingController);
    const feed = TestBed.inject(LiveFeed);
    feed.connect(EVENT_ID);
    http.expectOne(EVENT_URL).flush(event(onAir));
    await vi.advanceTimersByTimeAsync(0); // deixa a Promise do GET resolver
    const es = FakeEventSource.instances.at(-1)!;
    return { feed, es };
  }

  beforeEach(() => {
    vi.useFakeTimers();
    FakeEventSource.instances = [];
    vi.stubGlobal('EventSource', FakeEventSource);
  });
  afterEach(() => {
    http?.verify();
    TestBed.resetTestingModule(); // destrói o feed (DestroyRef) e para os timers
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('busca o evento e abre o stream SSE do evento', async () => {
    const { feed, es } = await connect();
    expect(feed.event()?.name).toBe('Copa Verão de Motocross – Etapa 2');
    expect(feed.onAirHeatId()).toBe('h1');
    expect(es.url).toBe(`${EVENT_URL}/stream`);
    expect(feed.mode()).toBe('sse');
  });

  it('uma mensagem `heat` atualiza `heats`', async () => {
    const { feed, es } = await connect();
    es.open();
    es.emit('heat', heat('h1', 1));
    expect(feed.heats().get('h1')?.version).toBe(1);
  });

  it('version 7 seguida da 6 mantém a 7', async () => {
    const { feed, es } = await connect();
    es.emit('heat', heat('h1', 7, 7));
    es.emit('heat', heat('h1', 6, 6));
    expect(feed.heats().get('h1')?.version).toBe(7);
    expect(feed.heats().get('h1')?.categories[0].leaderLaps).toBe(7);
  });

  it('uma mensagem `on-air` troca `onAirHeatId`', async () => {
    const { feed, es } = await connect();
    es.emit('on-air', { heatId: 'h2' });
    expect(feed.onAirHeatId()).toBe('h2');
    es.emit('on-air', { heatId: null });
    expect(feed.onAirHeatId()).toBeNull();
  });

  it('3 erros seguidos: polling a cada 3 s; aos 60 s tenta o SSE de novo e volta a `sse` no onopen', async () => {
    const { feed, es } = await connect();
    es.fail();
    es.fail();
    expect(feed.mode()).toBe('sse');
    es.fail();
    expect(feed.mode()).toBe('polling');
    expect(es.readyState).toBe(FakeEventSource.CLOSED);

    // O primeiro ciclo é imediato; depois, a cada 3 s: evento + bateria no ar.
    http.expectOne(EVENT_URL).flush(event('h1'));
    await vi.advanceTimersByTimeAsync(0);
    http.expectOne(`${LIVE_API_URL}/heats/h1`).flush(heat('h1', 2));
    await vi.advanceTimersByTimeAsync(0);
    expect(feed.heats().get('h1')?.version).toBe(2);

    await vi.advanceTimersByTimeAsync(POLL_MS);
    http.expectOne(EVENT_URL).flush(event('h1'));
    await vi.advanceTimersByTimeAsync(0);
    http.expectOne(`${LIVE_API_URL}/heats/h1`).flush(heat('h1', 3));
    await vi.advanceTimersByTimeAsync(0);
    expect(feed.heats().get('h1')?.version).toBe(3);

    // Até os 60 s, só polling (19 ciclos a mais); nenhum EventSource novo.
    for (let i = 0; i < SSE_RETRY_MS / POLL_MS - 1; i++) {
      await vi.advanceTimersByTimeAsync(POLL_MS);
      http.expectOne(EVENT_URL).flush(event(null));
      await vi.advanceTimersByTimeAsync(0);
    }
    expect(FakeEventSource.instances).toHaveLength(2);
    const retry = FakeEventSource.instances[1];
    retry.open();
    expect(feed.mode()).toBe('sse');

    await vi.advanceTimersByTimeAsync(POLL_MS * 3);
    http.expectNone(EVENT_URL); // polling parou
  });

  it('em polling, uma nova tentativa de SSE que falha é fechada e espera mais 60 s', async () => {
    const { feed, es } = await connect(null);
    es.fail({ closed: true }); // 503 LIVE_BUSY: o navegador não reconecta sozinho
    expect(feed.mode()).toBe('polling');
    http.expectOne(EVENT_URL).flush(event(null));

    for (let i = 0; i < SSE_RETRY_MS / POLL_MS; i++) {
      await vi.advanceTimersByTimeAsync(POLL_MS);
      http.expectOne(EVENT_URL).flush(event(null));
    }
    const retry = FakeEventSource.instances[1];
    retry.fail();
    expect(retry.readyState).toBe(FakeEventSource.CLOSED);
    expect(feed.mode()).toBe('polling');
  });

  it('sem EventSource no navegador, já começa em polling', async () => {
    vi.stubGlobal('EventSource', undefined);
    TestBed.configureTestingModule({ providers: [LiveFeed, provideHttpClient(), provideHttpClientTesting()] });
    http = TestBed.inject(HttpTestingController);
    const feed = TestBed.inject(LiveFeed);
    feed.connect(EVENT_ID);
    expect(feed.mode()).toBe('polling');
    http.match(EVENT_URL).forEach((r) => r.flush(event(null)));
    await vi.advanceTimersByTimeAsync(SSE_RETRY_MS);
    http.match(EVENT_URL).forEach((r) => r.flush(event(null)));
    expect(feed.mode()).toBe('polling');
  });

  it('46 s sem mensagem nem ping: `stale`; uma mensagem nova limpa', async () => {
    const { feed, es } = await connect();
    es.open();
    expect(feed.stale()).toBe(false);
    await vi.advanceTimersByTimeAsync(STALE_MS - 1_000);
    expect(feed.stale()).toBe(false);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(feed.stale()).toBe(true);
    es.emit('heat', heat('h1', 1));
    expect(feed.stale()).toBe(false);
  });

  it('conexão aberta que só recebe ping (a cada 20 s) não fica `stale`; sem ping, fica depois de 45 s', async () => {
    const { feed, es } = await connect();
    es.open();
    for (let i = 0; i < 5; i++) {
      await vi.advanceTimersByTimeAsync(20_000);
      es.emit('ping', {});
    }
    expect(feed.stale()).toBe(false); // 100 s só com ping
    expect(feed.heats().size).toBe(0); // o ping não traz dados

    await vi.advanceTimersByTimeAsync(STALE_MS - 1_000);
    expect(feed.stale()).toBe(false);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(feed.stale()).toBe(true);
  });

  it('fecha o stream e para os timers quando a tela é destruída; connect depois disso não abre nada', async () => {
    const { feed, es } = await connect();
    es.fail({ closed: true }); // entra em polling (timers de 3 s e 60 s)
    http.expectOne(EVENT_URL).flush(event(null));
    TestBed.resetTestingModule();
    expect(es.readyState).toBe(FakeEventSource.CLOSED);
    await vi.advanceTimersByTimeAsync(SSE_RETRY_MS);
    http.expectNone(EVENT_URL);
    feed.connect(EVENT_ID);
    expect(FakeEventSource.instances).toHaveLength(1);
    http.expectNone(EVENT_URL);
  });

  it('loadHeat busca uma bateria encerrada por GET', async () => {
    const { feed } = await connect();
    const loaded = feed.loadHeat('h9');
    http.expectOne(`${LIVE_API_URL}/heats/h9`).flush(heat('h9', 4));
    await expect(loaded).resolves.toBeUndefined();
    expect(feed.heats().get('h9')?.version).toBe(4);
  });

  it('loadHeat rejeita quando o GET falha (quem chamou decide se tenta de novo)', async () => {
    const { feed } = await connect();
    const loaded = feed.loadHeat('h9');
    http.expectOne(`${LIVE_API_URL}/heats/h9`).flush(null, { status: 500, statusText: 'Erro' });
    await expect(loaded).rejects.toBeDefined();
    expect(feed.heats().has('h9')).toBe(false);
  });

  it('loadDay pede a geral do dia da categoria (com `dia` opcional)', async () => {
    const { feed } = await connect();
    const dto = { categoryId: 'mx2', day: '2026-12-05', heatIds: [], provisional: true, rows: [] };
    const result = feed.loadDay('mx2', '2026-12-05');
    http.expectOne(`${EVENT_URL}/categories/mx2/day?dia=2026-12-05`).flush(dto);
    await expect(result).resolves.toEqual(dto);
    const today = feed.loadDay('mx2');
    http.expectOne(`${EVENT_URL}/categories/mx2/day`).flush(dto);
    await expect(today).resolves.toEqual(dto);
  });
});

describe('withMovement', () => {
  it('marca quem subiu de posição desde a classificação anterior', () => {
    const prev = [row('27', 1), row('14', 2), row('72', 3)];
    const next = [row('14', 1), row('27', 2), row('72', 3), row('05', 4)];
    expect(withMovement(prev, next).map((r) => [r.raceNumber, r.movedUp])).toEqual([
      ['14', true],
      ['27', false],
      ['72', false],
      ['05', false], // novo na lista não "subiu"
    ]);
  });

  it('sem classificação anterior ou sem posição (DSQ/NC/DNS), ninguém subiu', () => {
    expect(withMovement(null, [row('27', 1)])[0].movedUp).toBe(false);
    expect(withMovement([row('27', null)], [row('27', 1)])[0].movedUp).toBe(false);
    expect(withMovement([row('27', 2)], [row('27', null)])[0].movedUp).toBe(false);
  });
});
