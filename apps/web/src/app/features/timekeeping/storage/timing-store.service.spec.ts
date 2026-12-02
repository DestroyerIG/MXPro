import { TestBed } from '@angular/core/testing';
import Dexie from 'dexie';
import type { HeatPackDto } from '@mxpro/shared';
import { TimingStore } from './timing-store.service';
import { TIMING_DB_NAME, type LocalTimingEvent } from './timing-db';

const HEAT = '11111111-1111-4111-8111-111111111111';
const OTHER_HEAT = '22222222-2222-4222-8222-222222222222';
const REG = '33333333-3333-4333-8333-333333333333';
let seq = 0;

function ev(over: Partial<LocalTimingEvent> = {}): LocalTimingEvent {
  seq += 1;
  return {
    id: `00000000-0000-4000-8000-${String(seq).padStart(12, '0')}`,
    heatId: HEAT,
    registrationId: REG,
    type: 'LAP_PASS',
    deviceTimestamp: 1_000 + seq,
    source: 'MANUAL',
    deviceId: 'dev-1',
    createdById: '44444444-4444-4444-8444-444444444444',
    payload: {},
    syncState: 'PENDING',
    origin: 'LOCAL',
    ...over,
  };
}

describe('TimingStore', () => {
  // Cada teste começa e termina com o banco do IndexedDB apagado, senão um vaza para o outro.
  beforeEach(async () => {
    await Dexie.delete(TIMING_DB_NAME);
  });
  afterEach(async () => {
    TestBed.inject(TimingStore).close();
    await Dexie.delete(TIMING_DB_NAME);
  });

  it('deviceId é gerado uma vez e continua o mesmo em outra instância (recarregar a página)', async () => {
    const first = await TestBed.inject(TimingStore).deviceId();
    expect(first).toMatch(/^[0-9a-f-]{36}$/);
    expect(await TestBed.inject(TimingStore).deviceId()).toBe(first);

    TestBed.inject(TimingStore).close();
    TestBed.resetTestingModule(); // instância nova do serviço = nova conexão com o banco
    expect(await TestBed.inject(TimingStore).deviceId()).toBe(first);
  });

  it('add + eventsOf devolve só os da bateria', async () => {
    const s = TestBed.inject(TimingStore);
    const a = ev();
    await s.add(a);
    await s.add(ev({ heatId: OTHER_HEAT }));
    expect(await s.eventsOf(HEAT)).toEqual([a]);
  });

  it('pending respeita a ordem de deviceTimestamp e o limite', async () => {
    const s = TestBed.inject(TimingStore);
    const late = ev({ deviceTimestamp: 3_000 });
    const early = ev({ deviceTimestamp: 1_000 });
    const mid = ev({ deviceTimestamp: 2_000 });
    await s.add(late);
    await s.add(early);
    await s.add(mid);
    expect((await s.pending(HEAT, 2)).map((e) => e.id)).toEqual([early.id, mid.id]);
  });

  it('markSynced tira do pendente; pendingCount soma todas as baterias', async () => {
    const s = TestBed.inject(TimingStore);
    const a = ev();
    const b = ev({ heatId: OTHER_HEAT });
    await s.add(a);
    await s.add(b);
    expect(await s.pendingCount()).toBe(2);
    await s.markSynced([a.id]);
    expect(await s.pendingCount()).toBe(1);
    expect(await s.pending(HEAT, 10)).toEqual([]);
    expect((await s.eventsOf(HEAT))[0].syncState).toBe('SYNCED');
  });

  it('markRejected guarda o código e tira do pendente', async () => {
    const s = TestBed.inject(TimingStore);
    const a = ev();
    await s.add(a);
    await s.markRejected([{ id: a.id, code: 'NOT_IN_HEAT' }]);
    expect(await s.pendingCount()).toBe(0);
    expect((await s.eventsOf(HEAT))[0]).toMatchObject({ syncState: 'REJECTED', rejectCode: 'NOT_IN_HEAT' });
  });

  it('putRemote grava eventos novos como SYNCED sem sobrescrever um LOCAL com o mesmo id', async () => {
    const s = TestBed.inject(TimingStore);
    const local = ev({ deviceTimestamp: 5_000 });
    await s.add(local);
    const remoteSameId = ev({ id: local.id, deviceTimestamp: 9_999, origin: 'REMOTE', syncState: 'SYNCED' });
    const remoteNew = ev({ origin: 'REMOTE', syncState: 'SYNCED' });
    await s.putRemote([remoteSameId, remoteNew]);

    const all = await s.eventsOf(HEAT);
    expect(all).toHaveLength(2);
    expect(all.find((e) => e.id === local.id)).toMatchObject({ deviceTimestamp: 5_000, origin: 'LOCAL', syncState: 'SYNCED' });
    expect(all.find((e) => e.id === remoteNew.id)).toMatchObject({ origin: 'REMOTE', syncState: 'SYNCED' });
  });

  it('putRemote preenche o registrationId de um evento "fora da lista" que o servidor identificou', async () => {
    const s = TestBed.inject(TimingStore);
    const local = ev({ registrationId: null, payload: { raceNumber: '77' } });
    await s.add(local);
    await s.putRemote([{ ...local, registrationId: REG, origin: 'REMOTE', syncState: 'SYNCED' }]);
    expect((await s.eventsOf(HEAT))[0]).toMatchObject({ registrationId: REG, origin: 'LOCAL', syncState: 'SYNCED' });
  });

  it('putRemote limpa o rejectCode ao marcar um evento rejeitado como SYNCED', async () => {
    const s = TestBed.inject(TimingStore);
    const a = ev();
    await s.add(a);
    await s.markRejected([{ id: a.id, code: 'INVALID' }]);
    await s.putRemote([{ ...a, origin: 'REMOTE', syncState: 'SYNCED' }]);
    const stored = (await s.eventsOf(HEAT))[0];
    expect(stored.syncState).toBe('SYNCED');
    expect(stored.rejectCode).toBeUndefined();
  });

  it('savePack / getPack / listPacks e meta', async () => {
    const s = TestBed.inject(TimingStore);
    const pack = { heat: { id: HEAT }, entries: [], categories: [], serverNow: 1 } as unknown as HeatPackDto;
    await s.savePack(pack);
    expect(await s.getPack(HEAT)).toMatchObject({ heat: { id: HEAT } });
    expect((await s.getPack(HEAT))?.downloadedAt).toBeGreaterThan(0);
    expect(await s.listPacks()).toHaveLength(1);
    expect(await s.getPack(OTHER_HEAT)).toBeUndefined();

    await s.setMeta('x', { a: 1 });
    expect(await s.getMeta<{ a: number }>('x')).toEqual({ a: 1 });
    expect(await s.getMeta('nada')).toBeUndefined();
  });
});
