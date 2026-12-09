import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { LIVE_API_URL } from './live-api';
import type { LiveHeatSummaryDto } from '@mxpro/shared';
import { EVENT_REFRESH_MS, LiveFeed, POLL_MS, SSE_RETRY_MS, STALE_MS } from './live-feed.service';
import { withMovement } from './live.model';
import { FakeEventSource, TEST_EVENT_ID, liveEvent, liveHeat, liveRow } from './live.testing';

const EVENT_ID = TEST_EVENT_ID;
const EVENT_URL = `${LIVE_API_URL}/events/${EVENT_ID}`;
const event = liveEvent;
const row = liveRow;
const heat = (id: string, version: number, leaderLaps = 3) => liveHeat(id, version, { leaderLaps });
const HEAT_URL = (id: string) => `${LIVE_API_URL}/heats/${id}`;
const summary = (id: string, status: LiveHeatSummaryDto['status'] = 'IN_PROGRESS', version = 1): LiveHeatSummaryDto => ({
  id,
  name: `Bateria ${id.slice(1)}`,
  status,
  scheduledAt: null,
  startedAt: 1,
  day: '2026-12-05',
  categoryIds: ['mx2'],
  version,
});
/** Evento cujo resumo conhece h1 e h2 (as baterias que os testes usam no stream). */
const knownEvent = (onAir: string | null = 'h1', ...heats: LiveHeatSummaryDto[]) =>
  event(onAir, { heats: heats.length ? heats : [summary('h1'), summary('h2')] });

describe('LiveFeed', () => {
  let http: HttpTestingController;

  /** Cria o feed, conecta e responde o GET inicial do evento. */
  async function connect(onAir: string | null = 'h1') {
    TestBed.configureTestingModule({ providers: [LiveFeed, provideHttpClient(), provideHttpClientTesting()] });
    http = TestBed.inject(HttpTestingController);
    const feed = TestBed.inject(LiveFeed);
    feed.connect(EVENT_ID);
    http.expectOne(EVENT_URL).flush(knownEvent(onAir));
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
    // Saiu do polling: relê o evento uma vez (ressincroniza).
    http.expectOne(EVENT_URL).flush(event(null));
    await vi.advanceTimersByTimeAsync(0);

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
    // Os GETs do polling que ficaram sem resposta por mais de 10 s já desistiram (LIVE_HTTP_TIMEOUT_MS).
    http.match(EVENT_URL).filter((r) => !r.cancelled).forEach((r) => r.flush(event(null)));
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
      if (i === 2) http.expectOne(EVENT_URL).flush(knownEvent()); // releitura do resumo aos 60 s
    }
    expect(feed.stale()).toBe(false); // 100 s só com ping
    expect(feed.heats().size).toBe(0); // o ping não traz dados

    await vi.advanceTimersByTimeAsync(21_000);
    http.expectOne(EVENT_URL).flush(knownEvent()); // releitura dos 120 s (a resposta não conta como mensagem do stream)
    await vi.advanceTimersByTimeAsync(STALE_MS - 1_000 - 21_000);
    expect(feed.stale()).toBe(false);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(feed.stale()).toBe(true);
  });

  it('reconexão do SSE (queda curta): relê o evento e busca as baterias que divergem do resumo novo', async () => {
    const { feed, es } = await connect('h1');
    es.open();
    es.emit('on-air', { heatId: 'h1' });
    es.emit('heat', heat('h1', 1)); // em prova
    es.emit('heat', heat('h2', 1)); // em prova
    http.expectNone(EVENT_URL); // primeira abertura: nada a ressincronizar

    // Cai e o navegador reconecta sozinho (menos de 3 erros): a bandeirada de h1 e a troca para h2 se perderam.
    es.fail();
    es.open();
    expect(feed.mode()).toBe('sse');
    http.expectOne(EVENT_URL).flush(knownEvent('h2', summary('h1', 'FINISHED'), summary('h2')));
    await vi.advanceTimersByTimeAsync(0);
    expect(feed.onAirHeatId()).toBe('h2'); // o GET novo vale de novo para o "no ar"
    http.expectOne(HEAT_URL('h1')).flush(liveHeat('h1', 2, { finished: true }));
    // h2 está em prova: pode ter perdido voltas, busca também.
    http.expectOne(HEAT_URL('h2')).flush(heat('h2', 2, 5));
    await vi.advanceTimersByTimeAsync(0);
    expect(feed.heats().get('h1')?.heat.status).toBe('FINISHED');
    expect(feed.heats().get('h2')?.categories[0].leaderLaps).toBe(5);
  });

  it('em polling, busca também as baterias guardadas cujo status mudou no resumo e as em prova (telão fixado)', async () => {
    const { feed, es } = await connect('h2');
    es.open();
    es.emit('heat', heat('h1', 1)); // h1 em prova, fora do ar
    es.emit('heat', heat('h2', 1));
    es.emit('heat', liveHeat('h3', 1, { finished: true })); // encerrada; fora do resumo inicial: relê o evento
    http.expectOne(EVENT_URL).flush(knownEvent('h2', summary('h1'), summary('h2'), summary('h3', 'FINISHED')));
    await vi.advanceTimersByTimeAsync(0);
    es.fail({ closed: true });
    expect(feed.mode()).toBe('polling');

    // 1º ciclo: h1 recebeu a bandeirada; h2 segue no ar; h3 já era encerrada.
    http.expectOne(EVENT_URL).flush(knownEvent('h2', summary('h1', 'FINISHED'), summary('h2'), summary('h3', 'FINISHED')));
    await vi.advanceTimersByTimeAsync(0);
    http.expectOne(HEAT_URL('h2')).flush(heat('h2', 2));
    http.expectOne(HEAT_URL('h1')).flush(liveHeat('h1', 2, { finished: true }));
    http.expectNone(HEAT_URL('h3'));
    await vi.advanceTimersByTimeAsync(0);
    expect(feed.heats().get('h1')?.heat.status).toBe('FINISHED');

    // 2º ciclo: nada no ar; h2 continua em prova (ex.: telão fixado nela): busca de novo.
    await vi.advanceTimersByTimeAsync(POLL_MS);
    http.expectOne(EVENT_URL).flush(knownEvent(null, summary('h1', 'FINISHED'), summary('h2'), summary('h3', 'FINISHED')));
    await vi.advanceTimersByTimeAsync(0);
    http.expectOne(HEAT_URL('h2')).flush(heat('h2', 3, 6));
    http.expectNone(HEAT_URL('h1'));
    await vi.advanceTimersByTimeAsync(0);
    expect(feed.heats().get('h2')?.categories[0].leaderLaps).toBe(6);
  });

  it('`day` avisa a tela (categoria e dia) sem reler o evento', async () => {
    const { feed, es } = await connect('h1');
    es.open();
    expect(feed.dayChanged()).toBeNull();
    es.emit('day', { categoryId: 'end', day: '2026-12-05' });
    expect(feed.dayChanged()).toEqual({ categoryId: 'end', day: '2026-12-05' });
    http.expectNone(EVENT_URL);
    const first = feed.dayChanged();
    es.emit('day', { categoryId: 'end', day: '2026-12-05' });
    expect(feed.dayChanged()).not.toBe(first);
  });

  it('`official` relê o evento e avisa a tela (categoria e dia)', async () => {
    const { feed, es } = await connect('h1');
    es.open();
    expect(feed.officialChanged()).toBeNull();
    es.emit('official', { categoryId: 'mx2', day: '2026-12-05' });
    expect(feed.officialChanged()).toEqual({ categoryId: 'mx2', day: '2026-12-05' });
    http
      .expectOne(EVENT_URL)
      .flush({ ...knownEvent('h1'), officials: [{ categoryId: 'mx2', day: '2026-12-05', revision: 1 }] });
    await vi.advanceTimersByTimeAsync(0);
    expect(feed.event()?.officials).toEqual([{ categoryId: 'mx2', day: '2026-12-05', revision: 1 }]);

    // Reabriu e oficializou de novo: um aviso novo, mesmo com o mesmo conteúdo.
    const first = feed.officialChanged();
    es.emit('official', { categoryId: 'mx2', day: '2026-12-05' });
    expect(feed.officialChanged()).not.toBe(first);
    http.expectOne(EVENT_URL).flush(knownEvent('h1'));
    await vi.advanceTimersByTimeAsync(0);
  });

  it('`event: error` do servidor (foto inicial falhou depois do 200) 3 vezes: polling, mesmo com o onopen no meio', async () => {
    const { feed, es } = await connect('h1');
    // O navegador reabre sozinho e o servidor responde 200 de novo: o onopen não pode zerar a contagem.
    for (let i = 0; i < 2; i++) {
      es.open();
      es.serverError({ code: 'SNAPSHOT_FAILED' });
      expect(feed.mode()).toBe('sse');
    }
    es.open();
    es.serverError({ code: 'SNAPSHOT_FAILED' });
    expect(feed.mode()).toBe('polling');
    expect(es.readyState).toBe(FakeEventSource.CLOSED);
    // Releituras das reaberturas e o primeiro ciclo do polling.
    http.match(EVENT_URL).forEach((r) => r.flush(knownEvent(null)));
    await vi.advanceTimersByTimeAsync(0);
  });

  it('depois de uma mensagem boa, quedas comuns voltam a ser zeradas pelo onopen', async () => {
    const { feed, es } = await connect('h1');
    es.open();
    es.serverError({ code: 'SNAPSHOT_FAILED' });
    es.open();
    es.emit('ping', {}); // a conexão nova está viva
    es.fail();
    es.open();
    es.fail();
    es.open();
    es.fail();
    expect(feed.mode()).toBe('sse');
    http.match(EVENT_URL).forEach((r) => r.flush(knownEvent('h1'))); // releituras das reconexões
    await vi.advanceTimersByTimeAsync(0);
  });

  it('em polling, busca de novo a bateria encerrada e fora do ar cuja `version` subiu no resumo (correção do painel)', async () => {
    const { feed, es } = await connect('h2');
    es.open();
    es.emit('heat', liveHeat('h1', 5, { finished: true }));
    es.emit('heat', heat('h2', 5));
    es.fail({ closed: true });
    expect(feed.mode()).toBe('polling');

    // 1º ciclo: nada mudou em h1 (mesma versão).
    http.expectOne(EVENT_URL).flush(knownEvent('h2', summary('h1', 'FINISHED', 5), summary('h2', 'IN_PROGRESS', 5)));
    await vi.advanceTimersByTimeAsync(0);
    http.expectOne(HEAT_URL('h2')).flush(heat('h2', 5));
    http.expectNone(HEAT_URL('h1'));
    await vi.advanceTimersByTimeAsync(0);

    // 2º ciclo: o painel corrigiu h1 (DSQ desfeito): a versão subiu no resumo.
    await vi.advanceTimersByTimeAsync(POLL_MS);
    http.expectOne(EVENT_URL).flush(knownEvent('h2', summary('h1', 'FINISHED', 6), summary('h2', 'IN_PROGRESS', 5)));
    await vi.advanceTimersByTimeAsync(0);
    http.expectOne(HEAT_URL('h2')).flush(heat('h2', 5));
    http.expectOne(HEAT_URL('h1')).flush(liveHeat('h1', 6, { finished: true, rows: [liveRow('27', 1), liveRow('33', 2)] }));
    await vi.advanceTimersByTimeAsync(0);
    expect(feed.heats().get('h1')?.version).toBe(6);
    expect(feed.heats().get('h1')?.categories[0].rows).toHaveLength(2);
  });

  it('`heat` ou `on-air` de uma bateria fora do resumo relê o evento (uma vez por bateria)', async () => {
    const { feed, es } = await connect('h1');
    es.open();
    es.emit('heat', heat('h1', 1));
    es.emit('on-air', { heatId: 'h2' });
    es.emit('on-air', { heatId: null });
    http.expectNone(EVENT_URL); // baterias conhecidas (ou nenhuma): nada a reler

    es.emit('heat', heat('h9', 1)); // bateria criada depois que a página abriu
    es.emit('on-air', { heatId: 'h9' }); // GET já em andamento: não repete
    http.expectOne(EVENT_URL).flush(knownEvent('h9', summary('h1'), summary('h2'), summary('h9')));
    await vi.advanceTimersByTimeAsync(0);
    expect(feed.event()?.heats.map((h) => h.id)).toContain('h9');
    expect(feed.onAirHeatId()).toBe('h9'); // o stream continua mandando no "no ar"
  });

  it('bateria que nem o resumo novo conhece não gera um GET por mensagem', async () => {
    const { es } = await connect('h1');
    es.open();
    es.emit('heat', heat('h9', 1));
    http.expectOne(EVENT_URL).flush(knownEvent());
    await vi.advanceTimersByTimeAsync(0);
    es.emit('heat', heat('h9', 2));
    http.expectNone(EVENT_URL);
  });

  it('em SSE, relê o resumo do evento a cada 60 s (patrocinadores, baterias novas)', async () => {
    const { feed, es } = await connect('h1');
    es.open();
    await vi.advanceTimersByTimeAsync(EVENT_REFRESH_MS - 1_000);
    http.expectNone(EVENT_URL);
    await vi.advanceTimersByTimeAsync(1_000);
    http.expectOne(EVENT_URL).flush({ ...knownEvent('h1'), sponsors: [{ name: 'Novo', logoUrl: 'https://x.test/a.png' }] });
    await vi.advanceTimersByTimeAsync(0);
    expect(feed.event()?.sponsors.map((s) => s.name)).toEqual(['Novo']);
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
    const dto = { categoryId: 'mx2', day: '2026-12-05', heatIds: [], provisional: true, official: null, rows: [] };
    const result = feed.loadDay('mx2', '2026-12-05');
    const req = http.expectOne(`${EVENT_URL}/categories/mx2/day?dia=2026-12-05`);
    // Ignora o cache do navegador (`max-age=2`): a geral pode mudar duas vezes em menos de 2 s depois da bandeirada.
    expect(req.request.cache).toBe('no-cache');
    req.flush(dto);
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
