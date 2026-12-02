import { HttpTestingController, type TestRequest } from '@angular/common/http/testing';
import { EnvironmentInjector, createEnvironmentInjector } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Router, provideRouter } from '@angular/router';
import type { TimingEventDto, TimingEventsPage, TimingRejectCode, TimingSyncResponse } from '@mxpro/shared';
import Dexie from 'dexie';
import { LOGIN_URL, SessionService } from '../../core/auth/session.service';
import { TEST_USERS, provideTestHttp, sessionResponse, signInAs } from '../../core/auth/session.testing';
import { ConnectivityService } from '../../core/connectivity/connectivity.service';
import { ClockSync } from './storage/clock-sync.service';
import { TIMING_DB_NAME } from './storage/timing-db';
import { TimingStore } from './storage/timing-store.service';
import { TEST_HEAT_ID, buildTestPack, localEvent, regId } from './timing.testing';
import { TIMING_REQUEST_TIMEOUT_MS } from './sync/timing-api.service';
import { TimingOutbox, retryDelayMs } from './timing-outbox.service';
import { TimingSession } from './timing-session.service';

const OTHER_HEAT_ID = '019a1000-0000-7000-8000-000000000002';
const THIRD_HEAT_ID = '019a1000-0000-7000-8000-000000000003';
const settle = () => new Promise((resolve) => setTimeout(resolve));

type Mode = 'ok' | 'offline' | '401' | '500' | '429';

/**
 * Servidor falso: responde o que chegar no HttpTestingController (POST de lote e GET incremental).
 * Responder "o que chegar" (em vez de esperar um pedido exato) deixa o teste imune a uma segunda
 * passada do laço disparada por um effect.
 */
class FakeServer {
  mode: Mode = 'ok';
  readonly batches: { heatId: string; events: TimingEventDto[] }[] = [];
  readonly reject = new Map<string, TimingRejectCode>();
  /** Baterias cujo POST o servidor recusa por inteiro (ex.: 404 bateria apagada). */
  readonly failHeat = new Map<string, { status: number; code: string }>();
  /** Eventos que o servidor tem (de outros aparelhos); o cursor é a posição na lista. */
  remote: (TimingEventDto & { serverReceivedAt: number })[] = [];
  readonly sinceAsked: (string | null)[] = [];
  inFlight = 0;
  maxInFlight = 0;

  constructor(private readonly http: HttpTestingController) {}

  /** Responde tudo que estiver pendente até `work` terminar. */
  async drive<T>(work: Promise<T>): Promise<T> {
    let done = false;
    void work.finally(() => (done = true)).catch(() => undefined);
    while (!done) {
      await settle();
      const open = this.http.match(() => true);
      this.inFlight = open.length;
      this.maxInFlight = Math.max(this.maxInFlight, open.length);
      open.forEach((req) => this.answer(req));
    }
    return work;
  }

  private answer(req: TestRequest): void {
    if (this.mode === 'offline') return req.error(new ProgressEvent('error'));
    if (this.mode === '401') return req.flush({ code: 'UNAUTHENTICATED', message: 'Entre de novo.' }, { status: 401, statusText: 'Unauthorized' });
    if (this.mode === '500') return req.flush({ code: 'INTERNAL', message: 'Erro.' }, { status: 500, statusText: 'Server Error' });
    if (this.mode === '429') return req.flush({ code: 'RATE_LIMIT', message: 'Calma.' }, { status: 429, statusText: 'Too Many Requests' });
    const heatId = req.request.url.split('/')[4];
    const heatFailure = this.failHeat.get(heatId);
    if (req.request.method === 'POST' && heatFailure) {
      return req.flush({ code: heatFailure.code, message: 'Erro.' }, { status: heatFailure.status, statusText: 'Error' });
    }
    if (req.request.method === 'POST') {
      const events = (req.request.body as { events: TimingEventDto[] }).events;
      this.batches.push({ heatId, events });
      const rejected = events.filter((e) => this.reject.has(e.id)).map((e) => ({ id: e.id, code: this.reject.get(e.id)! }));
      const body: TimingSyncResponse = {
        accepted: events.filter((e) => !this.reject.has(e.id)).map((e) => e.id),
        rejected,
        warnings: [],
        serverNow: Date.now(),
      };
      return req.flush(body);
    }
    const since = req.request.params.get('since');
    this.sinceAsked.push(since);
    if (since !== null && Number.isNaN(Number(since))) {
      return req.flush({ code: 'INVALID_CURSOR', message: 'Cursor inválido.' }, { status: 400, statusText: 'Bad Request' });
    }
    const from = since ? Number(since) : 0;
    const events = this.remote.slice(from, from + 500);
    const page: TimingEventsPage = { events, nextCursor: events.length ? String(from + events.length) : null, serverNow: Date.now() };
    req.flush(page);
  }
}

describe('TimingOutbox (sincronização com a API)', () => {
  beforeEach(async () => {
    localStorage.clear();
    await Dexie.delete(TIMING_DB_NAME);
  });
  afterEach(async () => {
    TestBed.inject(TimingStore).close();
    await Dexie.delete(TIMING_DB_NAME);
  });

  async function setup(seed: Parameters<typeof localEvent>[0][] = [], opts: { offline?: boolean } = {}) {
    TestBed.configureTestingModule({
      providers: [TimingSession, TimingOutbox, provideRouter([{ path: '**', children: [] }]), provideTestHttp()],
    });
    if (opts.offline) TestBed.inject(ConnectivityService).simulateOffline.set(true);
    await signInAs('TIMEKEEPER');
    const http = TestBed.inject(HttpTestingController);
    const store = TestBed.inject(TimingStore);
    await store.savePack(buildTestPack());
    for (const over of seed) await store.add(localEvent(over));
    const session = TestBed.inject(TimingSession);
    const server = new FakeServer(http);
    const outbox = TestBed.inject(TimingOutbox);
    expect(await session.open(TEST_HEAT_ID)).toBe('OK');
    const sync = () => server.drive(outbox.syncNow());
    return { http, store, session, outbox, server, sync };
  }

  const laps = (n: number, over: Parameters<typeof localEvent>[0] = {}) =>
    Array.from({ length: n }, (_, i) => ({ registrationId: regId('27'), deviceTimestamp: 2_000_000 - i * 10, ...over }));

  it('envia os pendentes em lotes de 50, em ordem de horário, um por vez, e marca SYNCED', async () => {
    const { store, outbox, server, sync } = await setup(laps(120));
    expect(outbox.pendingCount()).toBe(120);

    await sync();

    expect(server.batches.map((b) => b.events.length)).toEqual([50, 50, 20]);
    const sent = server.batches.flatMap((b) => b.events.map((e) => e.deviceTimestamp));
    expect(sent).toEqual([...sent].sort((a, b) => a - b));
    expect(server.batches[0].events[0]).not.toHaveProperty('syncState'); // só o contrato da API sobe
    expect(server.maxInFlight).toBe(1);
    expect(await store.pendingCount()).toBe(0);
    expect(outbox.pendingCount()).toBe(0);
    expect(TestBed.inject(ConnectivityService).online()).toBe(true);
    expect(TestBed.inject(ClockSync).synced()).toBe(true); // a resposta alimentou o relógio
  });

  it('falha ao guardar o nome do usuário no aparelho não trava o envio nem vira "offline"', async () => {
    const { store, outbox, server, sync } = await setup(laps(3));
    vi.spyOn(store, 'setMeta').mockRejectedValueOnce(new DOMException('cota cheia', 'QuotaExceededError'));
    await sync();
    expect(server.batches.map((b) => b.events.length)).toEqual([3]);
    expect(outbox.pendingCount()).toBe(0);
    expect(TestBed.inject(ConnectivityService).online()).toBe(true);
  });

  it('chamadas simultâneas de syncNow não abrem um segundo laço (no máximo um pedido em voo)', async () => {
    const { outbox, server } = await setup(laps(60));
    const both = Promise.all([outbox.syncNow(), outbox.syncNow()]);
    await server.drive(both);
    expect(server.batches.map((b) => b.events.length)).toEqual([50, 10]);
    expect(server.maxInFlight).toBe(1);
  });

  it('pendentes de outra bateria sobem para a rota daquela bateria', async () => {
    const { server, store, sync } = await setup([
      { registrationId: regId('27') },
      { heatId: OTHER_HEAT_ID, registrationId: regId('14') },
    ]);
    await sync();
    expect(server.batches.map((b) => b.heatId).sort()).toEqual([OTHER_HEAT_ID, TEST_HEAT_ID].sort());
    expect(await store.pendingCount()).toBe(0);
  });

  it('um toque já dispara o envio (sem esperar o ciclo de 5 s)', async () => {
    const { session, server } = await setup();
    const start = (await session.start())!;
    await server.drive(vi.waitFor(() => expect(server.batches.flatMap((b) => b.events.map((e) => e.id))).toContain(start.id)));
  });

  it('sem rede: pendentes continuam na fila e a tela passa a offline', async () => {
    const { store, outbox, server, sync } = await setup(laps(3));
    server.mode = 'offline';
    await sync();
    expect(await store.pendingCount()).toBe(3);
    expect(outbox.pendingCount()).toBe(3);
    expect(outbox.online()).toBe(false);

    server.mode = 'ok';
    await sync();
    expect(outbox.pendingCount()).toBe(0);
    expect(outbox.online()).toBe(true);
  });

  it('erro 5xx: mantém pendentes e conta como offline', async () => {
    const { outbox, server, sync } = await setup(laps(2));
    server.mode = '500';
    await sync();
    expect(outbox.pendingCount()).toBe(2);
    expect(outbox.online()).toBe(false);
  });

  it('429 (limite de envios) é só "tente mais tarde": nada é recusado', async () => {
    const { store, outbox, server, sync } = await setup(laps(2));
    server.mode = '429';
    await sync();
    expect(outbox.pendingCount()).toBe(2);
    expect(outbox.rejectedCount()).toBe(0);
    expect((await store.eventsOf(TEST_HEAT_ID)).every((e) => e.syncState === 'PENDING')).toBe(true);
  });

  it('espera crescente após falhas: 5, 10, 20 e no máximo 30 s', () => {
    expect([0, 1, 2, 3, 4, 9].map(retryDelayMs)).toEqual([5_000, 5_000, 10_000, 20_000, 30_000, 30_000]);
  });

  it('401: liga needsLogin, fila intacta e NÃO leva ao login (a tela de pista continua aberta)', async () => {
    const { store, outbox, server, sync } = await setup(laps(4));
    const navigate = vi.spyOn(TestBed.inject(Router), 'navigate');
    server.mode = '401';
    await sync();
    expect(outbox.needsLogin()).toBe(true);
    expect(await store.pendingCount()).toBe(4);
    expect(TestBed.inject(SessionService).user()).toEqual(TEST_USERS.TIMEKEEPER);
    expect(navigate).not.toHaveBeenCalled();

    server.mode = 'ok'; // entrou de novo em outra aba: o próximo envio funciona e o aviso some
    await sync();
    expect(outbox.needsLogin()).toBe(false);
    expect(outbox.pendingCount()).toBe(0);
  });

  it('recusa NOT_IN_HEAT: evento fica REJECTED (visível, não apagado) e conta em rejectedCount', async () => {
    const { store, outbox, server, sync } = await setup(laps(2));
    const [bad] = await store.pending(TEST_HEAT_ID, 1);
    server.reject.set(bad.id, 'NOT_IN_HEAT');
    await sync();
    expect(outbox.rejectedCount()).toBe(1);
    expect(outbox.pendingCount()).toBe(0);
    expect((await store.eventsOf(TEST_HEAT_ID)).find((e) => e.id === bad.id)).toMatchObject({ syncState: 'REJECTED', rejectCode: 'NOT_IN_HEAT' });
  });

  it('recusa WRONG_USER: continua PENDENTE e aparece em waitingForUser com o nome do autor', async () => {
    const { store, outbox, server, sync } = await setup(laps(2));
    const [first] = await store.pending(TEST_HEAT_ID, 1);
    server.reject.set(first.id, 'WRONG_USER');
    await sync();
    expect(outbox.rejectedCount()).toBe(0);
    expect(outbox.pendingCount()).toBe(1);
    expect((await store.eventsOf(TEST_HEAT_ID)).find((e) => e.id === first.id)?.syncState).toBe('PENDING');
    expect(outbox.waitingForUser()).toEqual({ name: TEST_USERS.TIMEKEEPER.name, count: 1 });

    await sync(); // não reenvia em loop o que o servidor já disse que é de outra pessoa
    expect(server.batches.flatMap((b) => b.events).filter((e) => e.id === first.id)).toHaveLength(1);
  });

  it('lançamentos de outro usuário do aparelho não sobem em nome de quem entrou agora', async () => {
    const { outbox, server, session, sync } = await setup();
    server.mode = 'offline';
    await session.start();
    await session.recordLap(regId('27'));
    await sync(); // offline: ficam pendentes (e o aparelho guarda o nome de quem lançou)

    // Outra pessoa entra no mesmo aparelho.
    const auth = TestBed.inject(SessionService);
    const login = auth.login({ email: TEST_USERS.ORGANIZER.email, password: 'x' });
    TestBed.inject(HttpTestingController).expectOne(LOGIN_URL).flush(sessionResponse('ORGANIZER'));
    await login;

    server.mode = 'ok';
    await sync();
    expect(server.batches.flatMap((b) => b.events)).toHaveLength(0);
    expect(outbox.pendingCount()).toBe(2);
    expect(outbox.waitingForUser()).toEqual({ name: TEST_USERS.TIMEKEEPER.name, count: 2 });
  });

  it('eventos de outros aparelhos entram no aparelho e na sessão; o cursor fica salvo', async () => {
    const { store, session, server, sync } = await setup();
    const remoteLap = { ...localEvent({ registrationId: regId('14'), deviceId: 'tablet-b' }), serverReceivedAt: Date.now() };
    const { syncState: _s, origin: _o, ...dto } = remoteLap;
    server.remote = [dto];

    await sync();

    expect(session.events().find((e) => e.id === dto.id)).toMatchObject({ origin: 'REMOTE', syncState: 'SYNCED', deviceId: 'tablet-b' });
    expect(session.events().find((e) => e.id === dto.id)).not.toHaveProperty('serverReceivedAt');
    expect((await store.eventsOf(TEST_HEAT_ID)).some((e) => e.id === dto.id && e.origin === 'REMOTE')).toBe(true);
    expect(await store.getMeta(`cursor:${TEST_HEAT_ID}`)).toBe('1');

    await sync(); // as leituras seguintes partem do cursor salvo; página vazia mantém o cursor
    // (pode haver mais de uma passada: o effect da abertura e o syncNow do teste se juntam)
    const [first, ...later] = server.sinceAsked;
    expect(first).toBeNull();
    expect(later.length).toBeGreaterThan(0);
    expect(later.every((c) => c === '1')).toBe(true);
    expect(await store.getMeta(`cursor:${TEST_HEAT_ID}`)).toBe('1');
  });

  it('página cheia (500): pede a próxima na hora', async () => {
    const { session, server, sync } = await setup();
    server.remote = Array.from({ length: 501 }, () => {
      const { syncState: _s, origin: _o, ...dto } = localEvent({ registrationId: regId('14'), deviceId: 'tablet-b' });
      return { ...dto, serverReceivedAt: Date.now() };
    });
    await sync();
    expect(server.sinceAsked.slice(0, 2)).toEqual([null, '500']); // a 2ª página veio na mesma passada
    expect(session.events()).toHaveLength(501);
  });

  it('não mexe na sessão antes de open() terminar (nada se perde na abertura)', async () => {
    TestBed.configureTestingModule({
      providers: [TimingSession, TimingOutbox, provideRouter([{ path: '**', children: [] }]), provideTestHttp()],
    });
    await signInAs('TIMEKEEPER');
    const http = TestBed.inject(HttpTestingController);
    const store = TestBed.inject(TimingStore);
    await store.savePack(buildTestPack());
    await store.add(localEvent({ registrationId: regId('27') }));
    const outbox = TestBed.inject(TimingOutbox);
    const session = TestBed.inject(TimingSession);

    await outbox.syncNow(); // sessão ainda não aberta: não envia nada
    expect(http.match(() => true)).toHaveLength(0);

    const server = new FakeServer(http);
    await session.open(TEST_HEAT_ID);
    await server.drive(outbox.syncNow());
    expect(server.batches).toHaveLength(1);
    expect(session.events().every((e) => e.syncState === 'SYNCED')).toBe(true);
  });
  describe('rodada de correções', () => {
    afterEach(() => vi.useRealTimers());

    it('404 numa bateria não trava as outras nem a leitura da bateria aberta; os eventos dela ficam pendentes', async () => {
      const { store, server, outbox, sync } = await setup([
        { heatId: OTHER_HEAT_ID, registrationId: regId('14'), deviceTimestamp: 1_000 }, // mais antigo: vem antes de THIRD
        { heatId: THIRD_HEAT_ID, registrationId: regId('31'), deviceTimestamp: 2_000 },
        { registrationId: regId('27'), deviceTimestamp: 3_000 },
      ]);
      server.failHeat.set(OTHER_HEAT_ID, { status: 404, code: 'HEAT_NOT_FOUND' });
      await sync();

      expect(server.batches[0].heatId).toBe(TEST_HEAT_ID); // a bateria aberta vai primeiro
      expect(server.batches.map((b) => b.heatId)).toContain(THIRD_HEAT_ID);
      expect(server.sinceAsked.length).toBeGreaterThan(0); // a leitura da aberta aconteceu
      const pending = await store.allPending();
      expect(pending.map((e) => e.heatId)).toEqual([OTHER_HEAT_ID]);
      expect(outbox.syncErrors()).toEqual([{ heatId: OTHER_HEAT_ID, code: 'HEAT_NOT_FOUND' }]);
      expect(outbox.online()).toBe(true); // o servidor respondeu: não é falha de rede
    });

    it('conexão pendurada: desiste no timeout, conta como offline e os eventos ficam pendentes', async () => {
      // O rxjs `timeout` usa setInterval; só ele é falso (o IndexedDB falso continua com timers reais).
      vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
      const { store, outbox, http } = await setup(laps(2));
      await vi.waitFor(() => expect(http.match((r) => r.method === 'POST')).toHaveLength(1)); // nunca respondido
      const running = outbox.syncNow();
      vi.advanceTimersByTime(TIMING_REQUEST_TIMEOUT_MS);
      await running;
      expect(outbox.online()).toBe(false);
      expect(await store.pendingCount()).toBe(2);
      expect(outbox.pendingCount()).toBe(2);
    });

    it('ao sair da tela de pista, a falha do servidor não deixa o resto do app offline', async () => {
      TestBed.configureTestingModule({
        providers: [provideRouter([{ path: '**', children: [] }]), provideTestHttp()],
      });
      await signInAs('TIMEKEEPER');
      const store = TestBed.inject(TimingStore);
      await store.savePack(buildTestPack());
      // Injector filho = a tela: os services nascem e morrem com ele.
      const screen = createEnvironmentInjector([TimingSession, TimingOutbox], TestBed.inject(EnvironmentInjector));
      const server = new FakeServer(TestBed.inject(HttpTestingController));
      server.mode = 'offline';
      await screen.get(TimingSession).open(TEST_HEAT_ID);
      await server.drive(screen.get(TimingOutbox).syncNow());
      const connectivity = TestBed.inject(ConnectivityService);
      expect(connectivity.online()).toBe(false);

      screen.destroy();
      expect(connectivity.online()).toBe(true);
    });

    it('400 INVALID_CURSOR: esquece o cursor salvo e relê do começo', async () => {
      const { store, session, server, sync } = await setup();
      await store.setMeta(`cursor:${TEST_HEAT_ID}`, 'cursor-velho');
      const { syncState: _s, origin: _o, ...dto } = localEvent({ registrationId: regId('14'), deviceId: 'tablet-b' });
      server.remote = [{ ...dto, serverReceivedAt: Date.now() }];
      await sync();
      expect(server.sinceAsked.slice(0, 2)).toEqual(['cursor-velho', null]);
      expect(session.events().some((e) => e.id === dto.id)).toBe(true);
      expect(await store.getMeta(`cursor:${TEST_HEAT_ID}`)).toBe('1');
    });

    it('recusados por WRONG_USER são reenviados depois de entrar de novo (401 → sucesso)', async () => {
      const { store, outbox, server, sync } = await setup(laps(1));
      const [first] = await store.pending(TEST_HEAT_ID, 1);
      server.reject.set(first.id, 'WRONG_USER');
      await sync();
      expect(outbox.waitingForUser()?.count).toBe(1);

      server.mode = '401';
      await sync();
      expect(outbox.needsLogin()).toBe(true);

      server.mode = 'ok';
      server.reject.clear(); // agora a sessão é de quem lançou
      await sync();
      expect(outbox.pendingCount()).toBe(0);
      expect(outbox.waitingForUser()).toBeNull();
    });

    it('recusados por WRONG_USER voltam a ser tentados quando outro usuário entra', async () => {
      const { store, outbox, server, sync } = await setup(laps(1));
      const [first] = await store.pending(TEST_HEAT_ID, 1);
      server.reject.set(first.id, 'WRONG_USER');
      await sync();
      const auth = TestBed.inject(SessionService);
      // Outra pessoa entra e depois quem lançou volta: o conjunto de recusados é esquecido na troca.
      const relog = auth.login({ email: TEST_USERS.ORGANIZER.email, password: 'x' });
      TestBed.inject(HttpTestingController).expectOne(LOGIN_URL).flush(sessionResponse('ORGANIZER'));
      await relog;
      await sync();
      const back = auth.login({ email: TEST_USERS.TIMEKEEPER.email, password: 'x' });
      TestBed.inject(HttpTestingController).expectOne(LOGIN_URL).flush(sessionResponse('TIMEKEEPER'));
      await back;
      server.reject.clear();
      await sync();
      expect(server.batches.flatMap((b) => b.events).filter((e) => e.id === first.id).length).toBe(2);
      expect(outbox.pendingCount()).toBe(0);
    });

    it('o aviso de pendentes de outra pessoa aparece também offline', async () => {
      const { outbox } = await setup([{ registrationId: regId('27'), createdById: TEST_USERS.ORGANIZER.id }], { offline: true });
      await outbox.syncNow();
      expect(outbox.waitingForUser()).toEqual({ name: 'outro cronometrista', count: 1 });
    });

    it('chamada que chega logo depois do fim do laço (antes de liberar) não se perde', async () => {
      TestBed.configureTestingModule({
        providers: [TimingSession, TimingOutbox, provideRouter([{ path: '**', children: [] }]), provideTestHttp()],
      });
      await signInAs('TIMEKEEPER');
      const outbox = TestBed.inject(TimingOutbox);
      let calls = 0;
      // Simula o laço terminando com uma chamada nova enfileirada para o instante entre o fim e o finally.
      vi.spyOn(outbox as unknown as { loop: () => Promise<void> }, 'loop').mockImplementation(async () => {
        calls += 1;
        if (calls === 1) void Promise.resolve().then(() => outbox.syncNow());
      });
      await outbox.syncNow();
      expect(calls).toBe(2);
    });
  });
});
