import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import Dexie from 'dexie';
import { provideTestHttp, signInAs, TEST_USERS } from '../../core/auth/session.testing';
import { ClockSync } from './storage/clock-sync.service';
import { TIMING_DB_NAME } from './storage/timing-db';
import { TimingStore } from './storage/timing-store.service';
import { TEST_CONFIG_VERSION_ID, TEST_HEAT_ID, buildTestPack, localEvent, regId } from './timing.testing';
import { TimingSession } from './timing-session.service';

describe('TimingSession', () => {
  // Banco apagado entre os testes (fake-indexeddb): um teste não pode enxergar eventos do outro.
  beforeEach(async () => {
    await Dexie.delete(TIMING_DB_NAME);
  });
  afterEach(async () => {
    TestBed.inject(TimingStore).close();
    await Dexie.delete(TIMING_DB_NAME);
  });

  async function setup() {
    TestBed.configureTestingModule({ providers: [TimingSession, provideRouter([]), provideTestHttp()] });
    await signInAs('TIMEKEEPER');
    const store = TestBed.inject(TimingStore);
    await store.savePack(buildTestPack());
    const session = TestBed.inject(TimingSession);
    expect(await session.open(TEST_HEAT_ID)).toBe('OK');
    return { store, session };
  }

  /** Largada gravada, para os testes que precisam da bateria em andamento. */
  async function startedSetup() {
    const ctx = await setup();
    await ctx.session.start();
    return ctx;
  }

  it('open sem pacote baixado devolve NO_PACK', async () => {
    TestBed.configureTestingModule({ providers: [TimingSession, provideRouter([]), provideTestHttp()] });
    await signInAs('TIMEKEEPER');
    expect(await TestBed.inject(TimingSession).open(TEST_HEAT_ID)).toBe('NO_PACK');
  });

  it('antes de start() a bateria não largou; start() grava HEAT_START com as versões de configuração', async () => {
    const { session, store } = await setup();
    expect(session.started()).toBe(false);
    expect(session.startedAt()).toBeNull();

    const start = await session.start();
    expect(start).toMatchObject({
      type: 'HEAT_START',
      registrationId: null,
      origin: 'LOCAL',
      syncState: 'PENDING',
      source: 'MANUAL',
      createdById: TEST_USERS.TIMEKEEPER.id,
      payload: { configVersionIds: [TEST_CONFIG_VERSION_ID] },
    });
    expect(session.started()).toBe(true);
    expect(session.startedAt()).toBe(start!.deviceTimestamp);
    expect(await store.eventsOf(TEST_HEAT_ID)).toHaveLength(1);
  });

  it('cada toque é um evento novo com UUID, id do aparelho, horário do relógio sincronizado e autor', async () => {
    const { session, store } = await startedSetup();
    const lap = (await session.recordLap(regId('27')))!;
    expect(lap.id).toMatch(/^[0-9a-f-]{36}$/);
    expect(lap).toMatchObject({ type: 'LAP_PASS', registrationId: regId('27'), source: 'MANUAL', origin: 'LOCAL', syncState: 'PENDING' });
    expect(lap.deviceId).toBe(await store.deviceId());
    expect(Math.abs(lap.deviceTimestamp - TestBed.inject(ClockSync).now())).toBeLessThan(1000);
    expect(session.events().some((e) => e.id === lap.id)).toBe(true);
    expect((await store.eventsOf(TEST_HEAT_ID)).some((e) => e.id === lap.id)).toBe(true);
  });

  it('se o aparelho recusa a gravação, o toque NÃO aparece e o erro fixo liga', async () => {
    const { session, store } = await startedSetup();
    const before = session.events().length;
    vi.spyOn(store, 'add').mockRejectedValueOnce(new DOMException('cota cheia', 'QuotaExceededError'));

    expect(await session.recordLap(regId('27'))).toBeUndefined();
    expect(session.storageError()).toBe(true);
    expect(session.events()).toHaveLength(before);
    expect(session.pilots().find((p) => p.entry.registrationId === regId('27'))!.laps).toBe(0);
  });

  it('o evento só aparece depois que a gravação termina', async () => {
    const { session, store } = await startedSetup();
    const original = store.add.bind(store);
    let release!: () => void;
    vi.spyOn(store, 'add').mockImplementationOnce(async (e) => {
      await new Promise<void>((resolve) => (release = resolve));
      return original(e);
    });
    const before = session.events().length;
    const pending = session.recordLap(regId('27'));
    await Promise.resolve();
    expect(session.events()).toHaveLength(before); // ainda gravando: nada na tela
    release();
    await pending;
    expect(session.events()).toHaveLength(before + 1);
  });

  it('dois toques seguidos são gravados e aparecem, ordenados pelo horário do toque (não pelo fim da gravação)', async () => {
    const { session, store } = await startedSetup();
    let t = 9_000_000;
    vi.spyOn(TestBed.inject(ClockSync), 'now').mockImplementation(() => (t += 100));
    const original = store.add.bind(store);
    // O 1º toque demora mais para gravar que o 2º: termina depois.
    vi.spyOn(store, 'add').mockImplementationOnce(async (e) => {
      await new Promise((resolve) => setTimeout(resolve, 20));
      return original(e);
    });

    const [first, second] = await Promise.all([session.recordLap(regId('27')), session.recordLap(regId('14'))]);

    expect(first!.deviceTimestamp).toBeLessThan(second!.deviceTimestamp);
    const laps = session.events().filter((e) => e.type === 'LAP_PASS');
    expect(laps.map((e) => e.id)).toEqual([first!.id, second!.id]);
    expect((await store.eventsOf(TEST_HEAT_ID)).filter((e) => e.type === 'LAP_PASS')).toHaveLength(2);
  });

  it('recarregar a página: nova instância com o mesmo store mostra os mesmos eventos', async () => {
    const { session, store } = await startedSetup();
    await session.recordLap(regId('27'));
    await session.applyPenalty(regId('14'));
    await session.recordOffListLap('77');
    const shown = session.events().map((e) => e.id);

    const reloaded = TestBed.runInInjectionContext(() => new TimingSession());
    expect(await reloaded.open(TEST_HEAT_ID)).toBe('OK');
    expect(reloaded.events().map((e) => e.id)).toEqual(shown);
    expect(reloaded.started()).toBe(true);
    expect(reloaded.entries().some((e) => e.provisional && e.raceNumber === '77')).toBe(true);
    expect(await store.pendingCount()).toBe(shown.length);
  });

  it('desfazer acrescenta UNDO apontando para o evento; o original continua no log', async () => {
    const { session } = await startedSetup();
    const lap = (await session.recordLap(regId('27')))!;
    expect((await session.undoLast())?.id).toBe(lap.id);
    // Volta e UNDO podem cair no mesmo ms; a ordem entre eles é por UUID (aleatória), então busca pelo tipo.
    const undos = session.events().filter((e) => e.type === 'UNDO');
    expect(undos).toHaveLength(1);
    expect(undos[0]).toMatchObject({ type: 'UNDO', payload: { undoneEventId: lap.id } });
    expect(session.events().some((e) => e.id === lap.id)).toBe(true);
  });

  it('desfazer o mesmo evento duas vezes não gera UNDO duplicado', async () => {
    const { session } = await startedSetup();
    const lap = (await session.recordLap(regId('27')))!;
    await session.undo(lap.id);
    const count = session.events().length;
    expect(await session.undo(lap.id)).toBeUndefined();
    expect(session.events()).toHaveLength(count);
  });

  it('desfazer última só considera eventos lançados neste aparelho', async () => {
    const { session, store } = await startedSetup();
    const mine = (await session.recordLap(regId('27')))!;
    const remote = localEvent({ registrationId: regId('14'), deviceTimestamp: mine.deviceTimestamp + 1_000, origin: 'REMOTE', syncState: 'SYNCED' });
    await store.putRemote([remote]);
    session.mergeRemote([remote]);
    expect((await session.undoLast())?.id).toBe(mine.id);
  });

  it('a largada só é desfazível enquanto não há passagem válida', async () => {
    const { session } = await setup();
    const start = (await session.start())!;
    expect(session.canUndo()).toBe(true);
    expect((await session.undoLast())?.id).toBe(start.id);
    expect(session.started()).toBe(false);

    await session.start();
    const lap = (await session.recordLap(regId('27')))!;
    expect((await session.undoLast())?.id).toBe(lap.id); // desfaz a passagem
    expect((await session.undoLast())?.type).toBe('HEAT_START'); // sem passagem válida, a largada pode ir
    expect(session.started()).toBe(false);
  });

  it('com passagem válida de outro aparelho, a largada não pode mais ser desfeita', async () => {
    const { session } = await setup();
    const start = (await session.start())!;
    session.mergeRemote([
      localEvent({ registrationId: regId('27'), deviceTimestamp: start.deviceTimestamp + 60_000, origin: 'REMOTE', syncState: 'SYNCED' }),
    ]);
    expect(session.canUndo()).toBe(false);
    expect(await session.undoLast()).toBeUndefined();
    expect(session.started()).toBe(true);
  });

  it('penalidade usa o valor padrão da categoria do piloto', async () => {
    const { session } = await startedSetup();
    expect((await session.applyPenalty(regId('14')))!.payload.penaltyMs).toBe(10_000);
    expect(session.minLapMsOf(regId('14'))).toBe(45_000);
  });

  it('recordOffListLap com número desconhecido cria cartão provisório e evento sem inscrição', async () => {
    const { session } = await startedSetup();
    const event = (await session.recordOffListLap('77'))!;
    expect(event).toMatchObject({ type: 'LAP_PASS', registrationId: null, payload: { raceNumber: '77' } });
    const card = session.pilots().find((p) => p.entry.raceNumber === '77')!;
    expect(card.entry).toMatchObject({ provisional: true, registrationId: null, key: '#77' });
    expect(card.laps).toBe(1);
  });

  it('um segundo toque no cartão provisório continua sem inscrição e soma na mesma volta contada', async () => {
    const { session } = await startedSetup();
    await session.recordOffListLap('77');
    const again = (await session.recordLap('#77'))!;
    expect(again).toMatchObject({ registrationId: null, payload: { raceNumber: '77' } });
    expect(session.pilots().find((p) => p.entry.key === '#77')!.laps).toBe(2);
  });

  describe('fora da lista identificado pelo servidor (inscrição que não está no pacote)', () => {
    const OFF_REG = '019a1000-0000-7000-8000-00000000f099';

    it('o cartão continua com as mesmas voltas, a lista mostra o nº e o próximo toque soma a volta 2', async () => {
      const { session, store } = await startedSetup();
      const first = (await session.recordOffListLap('99'))!;
      // Servidor vinculou o nº 99 a uma inscrição confirmada que não estava no pacote (sync + pull).
      const linked = { ...first, registrationId: OFF_REG, origin: 'REMOTE' as const, syncState: 'SYNCED' as const };
      await store.putRemote([linked]);
      session.mergeRemote([linked]);

      const card = session.pilots().find((p) => p.entry.raceNumber === '99')!;
      expect(card.entry).toMatchObject({ key: OFF_REG, registrationId: OFF_REG, pilotName: 'Fora da lista', provisional: true });
      expect(card.laps).toBe(1);
      expect(session.passes()[0]).toMatchObject({ raceNumber: '99', lap: 1 });

      const second = (await session.recordOffListLap('99'))!;
      expect(second.registrationId).toBe(OFF_REG);
      expect(second.payload.raceNumber).toBe('99');
      expect(session.entries().filter((e) => e.raceNumber === '99')).toHaveLength(1);
      expect(session.pilots().find((p) => p.entry.key === OFF_REG)!.laps).toBe(2);
      expect(session.passes()[0]).toMatchObject({ raceNumber: '99', lap: 2 });

      // Recarregar a página: o vínculo veio do IndexedDB e o cartão continua igual.
      const reopened = TestBed.runInInjectionContext(() => new TimingSession());
      await reopened.open(TEST_HEAT_ID);
      expect(reopened.pilots().find((p) => p.entry.key === OFF_REG)).toMatchObject({ laps: 2, entry: { raceNumber: '99' } });
    });

    it('passagem de outro aparelho para inscrição fora do pacote aparece num cartão "Fora da lista"', async () => {
      const { session } = await startedSetup();
      session.mergeRemote([
        localEvent({ registrationId: OFF_REG, deviceId: 'tablet-2', origin: 'REMOTE', syncState: 'SYNCED', payload: { raceNumber: '99' }, deviceTimestamp: session.startedAt()! + 60_000 }),
      ]);
      expect(session.pilots().find((p) => p.entry.key === OFF_REG)).toMatchObject({ laps: 1, entry: { raceNumber: '99', pilotName: 'Fora da lista' } });
    });
  });

  it('recordOffListLap com número que já está na lista usa a inscrição dele', async () => {
    const { session } = await startedSetup();
    const event = (await session.recordOffListLap('27'))!;
    expect(event.registrationId).toBe(regId('27'));
    expect(event.payload.raceNumber).toBeUndefined();
    expect(session.entries().some((e) => e.provisional)).toBe(false);
  });

  describe('nº digitado sem zero à esquerda', () => {
    it('"5" acha o piloto "05" da lista', async () => {
      const { session } = await startedSetup();
      const event = (await session.recordOffListLap('5'))!;
      expect(event.registrationId).toBe(regId('05'));
      expect(session.entries().some((e) => e.provisional)).toBe(false);
    });

    it('"07" soma no cartão fora da lista "7" (e vice-versa)', async () => {
      const { session } = await startedSetup();
      await session.recordOffListLap('7');
      await session.recordOffListLap('07');
      expect(session.entries().filter((e) => e.provisional)).toHaveLength(1);
      expect(session.pilots().find((p) => p.entry.key === '#7')!.laps).toBe(2);
    });

    it('"5" não casa com "50"', async () => {
      const { session } = await startedSetup();
      await session.recordOffListLap('50');
      const five = (await session.recordOffListLap('5'))!;
      expect(five.registrationId).toBe(regId('05')); // vai para o 05, nunca para o cartão 50
      expect(session.pilots().find((p) => p.entry.key === '#50')!.laps).toBe(1);
    });

    // Mesma regra da API: nº exato; senão um ÚNICO nº igual sem zeros à esquerda. Mais de um = não identificado.
    describe('nº ambíguo fica como fora da lista', () => {
      const REG_005 = '019a1000-0000-7000-8000-00000000a005';

      /** Pacote com mais um piloto (outra categoria) cujo nº também vale 5 sem zeros à esquerda. */
      async function ambiguousSetup(extraNumber: string) {
        TestBed.configureTestingModule({ providers: [TimingSession, provideRouter([]), provideTestHttp()] });
        await signInAs('TIMEKEEPER');
        const store = TestBed.inject(TimingStore);
        const pack = buildTestPack();
        pack.entries.push({ ...pack.entries[0]!, registrationId: REG_005, raceNumber: extraNumber, pilotName: 'Outra Categoria' });
        await store.savePack(pack);
        const session = TestBed.inject(TimingSession);
        expect(await session.open(TEST_HEAT_ID)).toBe('OK');
        await session.start();
        return { store, session };
      }

      it('"5" com "05" e "005" na lista não vai para nenhum dos dois: cartão provisório #5', async () => {
        const { session } = await ambiguousSetup('005');
        const event = (await session.recordOffListLap('5'))!;
        expect(event).toMatchObject({ registrationId: null, payload: { raceNumber: '5' } });
        await session.recordOffListLap('5'); // o 2º toque soma no mesmo cartão provisório (nº exato)
        expect(session.pilots().find((p) => p.entry.key === '#5')!.laps).toBe(2);
        expect(session.pilots().find((p) => p.entry.key === regId('05'))!.laps).toBe(0);
        expect(session.pilots().find((p) => p.entry.key === REG_005)!.laps).toBe(0);
      });

      it('nº exato continua indo direto para o piloto ("05" e "005")', async () => {
        const { session } = await ambiguousSetup('005');
        expect((await session.recordOffListLap('05'))!.registrationId).toBe(regId('05'));
        expect((await session.recordOffListLap('005'))!.registrationId).toBe(REG_005);
      });

      it('dois nº exatos iguais (categorias diferentes) também ficam fora da lista', async () => {
        const { session } = await ambiguousSetup('05');
        const event = (await session.recordOffListLap('05'))!;
        expect(event).toMatchObject({ registrationId: null, payload: { raceNumber: '05' } });
      });

      it('cartão fora da lista já identificado entra na contagem: "05" na lista + "005" identificado → "5" fica provisório', async () => {
        const { session, store } = await startedSetup();
        const OFF_REG = '019a1000-0000-7000-8000-00000000f005';
        // Outro aparelho lançou o "005", que o servidor ligou a uma inscrição fora do nosso pacote.
        const remote = localEvent({ registrationId: OFF_REG, deviceId: 'tablet-2', origin: 'REMOTE', syncState: 'SYNCED', payload: { raceNumber: '005' }, deviceTimestamp: session.startedAt()! + 60_000 });
        await store.putRemote([remote]);
        session.mergeRemote([remote]);
        const event = (await session.recordOffListLap('5'))!;
        expect(event).toMatchObject({ registrationId: null, payload: { raceNumber: '5' } });
        expect(session.pilots().find((p) => p.entry.key === OFF_REG)!.laps).toBe(1);
      });
    });
  });

  it('duas largadas (uma de outro aparelho) valem a mais cedo e avisam a diferença', async () => {
    const { session } = await setup();
    const mine = (await session.start())!;
    expect(session.extraStartWarning()).toBeNull();
    session.mergeRemote([
      localEvent({ type: 'HEAT_START', deviceTimestamp: mine.deviceTimestamp + 2_500, origin: 'REMOTE', syncState: 'SYNCED', payload: { configVersionIds: [] } }),
    ]);
    expect(session.startedAt()).toBe(mine.deviceTimestamp);
    expect(session.extraStartWarning()).toEqual({ diffMs: 2_500 });
  });

  it('mergeRemote mantém o evento local (origem e dados) e só confirma o envio', async () => {
    const { session } = await startedSetup();
    const lap = (await session.recordLap(regId('27')))!;
    session.mergeRemote([{ ...lap, origin: 'REMOTE', syncState: 'SYNCED' }]);
    const merged = session.events().find((e) => e.id === lap.id)!;
    expect(merged).toMatchObject({ origin: 'LOCAL', syncState: 'SYNCED' });
    expect(session.events().filter((e) => e.id === lap.id)).toHaveLength(1);
  });

  it('o relógio restaurado do disco não conta como sincronizado', async () => {
    const { session, store } = await setup();
    await store.setMeta('clock', { offsetMs: 1234 });
    await session.open(TEST_HEAT_ID);
    expect(session.clockSynced()).toBe(false);
  });
  it('dois start() seguidos gravam uma única largada e não geram aviso de largada extra', async () => {
    const { session, store } = await setup();
    const [a, b] = await Promise.all([session.start(), session.start()]);
    expect(a).toBeDefined();
    expect(b?.id).toBe(a!.id); // mesma promessa
    expect((await store.eventsOf(TEST_HEAT_ID)).filter((e) => e.type === 'HEAT_START')).toHaveLength(1);
    expect(session.extraStartWarning()).toBeNull();
  });

  it('dois undoLast() seguidos desfazem as duas últimas ações, sem UNDO duplicado para o mesmo alvo', async () => {
    const { session, store } = await startedSetup();
    // Toques de uma pessoa nunca caem no mesmo milissegundo; sem avançar o relógio, os dois podiam empatar e o
    // desempate pelo id (aleatório) tornava "a última ação" sorteada.
    const clock = TestBed.inject(ClockSync);
    let t = clock.now();
    vi.spyOn(clock, 'now').mockImplementation(() => (t += 100));
    const first = (await session.recordLap(regId('27')))!;
    const second = (await session.recordLap(regId('14')))!;
    expect(second.deviceTimestamp).toBeGreaterThan(first.deviceTimestamp);

    const [u1, u2] = await Promise.all([session.undoLast(), session.undoLast()]);

    expect([u1?.id, u2?.id]).toEqual([second.id, first.id]);
    const undos = (await store.eventsOf(TEST_HEAT_ID)).filter((e) => e.type === 'UNDO').map((e) => e.payload.undoneEventId);
    expect(undos.sort()).toEqual([first.id, second.id].sort());
  });

  it('dois undo(id) do mesmo evento seguidos gravam um só UNDO', async () => {
    const { session, store } = await startedSetup();
    const lap = (await session.recordLap(regId('27')))!;
    await Promise.all([session.undo(lap.id), session.undo(lap.id)]);
    expect((await store.eventsOf(TEST_HEAT_ID)).filter((e) => e.type === 'UNDO')).toHaveLength(1);
  });

  it('toque sem bateria aberta não grava e liga o aviso notReady (nunca perde em silêncio)', async () => {
    TestBed.configureTestingModule({ providers: [TimingSession, provideRouter([]), provideTestHttp()] });
    await signInAs('TIMEKEEPER');
    const session = TestBed.inject(TimingSession); // sem open()
    expect(session.notReady()).toBe(false);
    expect(await session.recordOffListLap('77')).toBeUndefined();
    expect(session.notReady()).toBe(true);
  });

  it('recordOffListLap apara o número e rejeita vazio sem gravar', async () => {
    const { session, store } = await startedSetup();
    const before = (await store.eventsOf(TEST_HEAT_ID)).length;
    expect(await session.recordOffListLap('   ')).toBeUndefined();
    expect(await session.recordOffListLap('')).toBeUndefined();
    expect((await store.eventsOf(TEST_HEAT_ID)).length).toBe(before);
    expect((await session.recordOffListLap(' 77 '))!.payload.raceNumber).toBe('77');
  });
});
