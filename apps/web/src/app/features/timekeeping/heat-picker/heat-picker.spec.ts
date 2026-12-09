import { DATE_PIPE_DEFAULT_OPTIONS } from '@angular/common';
import type { Provider } from '@angular/core';
import { HttpTestingController, type TestRequest } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { Router, type Routes, provideRouter } from '@angular/router';
import { guestOnly } from '../../../core/auth/auth.guards';
import { LOGOUT_URL, SessionService } from '../../../core/auth/session.service';
import { ToastService } from '../../../shared/ui/toast/toast.service';
import type { HeatPackDto, TimekeepingHeatDto } from '@mxpro/shared';
import Dexie from 'dexie';
import { provideTestHttp, signInAs } from '../../../core/auth/session.testing';
import { ConnectivityService } from '../../../core/connectivity/connectivity.service';
import { TIMING_DB_NAME } from '../storage/timing-db';
import { TimingStore } from '../storage/timing-store.service';
import { buildTestPack, localEvent } from '../timing.testing';
import { HeatPicker } from './heat-picker';

const LIST_URL = '/api/timekeeping/heats';
const ID_A = '019a1000-0000-7000-8000-0000000000a1';
const ID_B = '019a1000-0000-7000-8000-0000000000a2';
const ID_C = '019a1000-0000-7000-8000-0000000000a3';

function heatDto(id: string, name: string, gridReady = true): TimekeepingHeatDto {
  const { timeZone: _timeZone, ...base } = buildTestPack().heat;
  return { ...base, id, name, gridReady };
}
const packOf = (id: string, name: string): HeatPackDto => {
  const pack = buildTestPack();
  return { ...pack, heat: { ...pack.heat, id, name }, serverNow: Date.now() };
};
const CONFLICT = { status: 409, statusText: 'Conflict' };

/** jsdom não tem `navigator.storage`: define (ou remove) para o teste e `afterEach` restaura. */
function stubStorage(value: unknown): void {
  Object.defineProperty(navigator, 'storage', { value, configurable: true });
}

describe('HeatPicker (escolha da bateria)', () => {
  beforeEach(async () => {
    await Dexie.delete(TIMING_DB_NAME);
  });
  afterEach(async () => {
    Reflect.deleteProperty(navigator, 'storage');
    TestBed.inject(TimingStore).close();
    await Dexie.delete(TIMING_DB_NAME);
  });

  async function setup(opts: { saved?: HeatPackDto[]; networkAvailable?: boolean; routes?: Routes; providers?: Provider[] } = {}) {
    TestBed.configureTestingModule({ providers: [provideRouter(opts.routes ?? []), provideTestHttp(), ...(opts.providers ?? [])] });
    await signInAs('TIMEKEEPER');
    const store = TestBed.inject(TimingStore);
    for (const pack of opts.saved ?? []) await store.savePack(pack);
    if (opts.networkAvailable === false) TestBed.inject(ConnectivityService).simulateOffline.set(true);
    const http = TestBed.inject(HttpTestingController);
    const fixture = TestBed.createComponent(HeatPicker);
    const el = fixture.nativeElement as HTMLElement;
    const until = (check: () => void) =>
      vi.waitFor(
        async () => {
          await fixture.whenStable();
          check();
        },
        { timeout: 5000, interval: 25 },
      );
    /** Espera a chamada aparecer (a tela as faz depois de ler o IndexedDB) e a devolve. */
    const request = async (url: string): Promise<TestRequest> => {
      let found: TestRequest | undefined;
      await vi.waitFor(() => {
        found = http.match(url)[0];
        expect(found).toBeDefined();
      });
      return found!;
    };
    const rows = () => Array.from(el.querySelectorAll('[data-heat]'));
    const row = (id: string) => el.querySelector<HTMLElement>(`[data-heat="${id}"]`)!;
    const text = (id: string) => row(id).textContent!.replace(/\s+/g, ' ').trim();
    return { fixture, el, store, http, until, request, rows, row, text };
  }

  it('online: baixa e salva o pacote das baterias com grid, e mostra "Pronta para offline"', async () => {
    const { store, request, until, text, row, el } = await setup();
    (await request(LIST_URL)).flush([heatDto(ID_A, 'Bateria 1'), heatDto(ID_B, 'Bateria 2')]);
    (await request(`${LIST_URL}/${ID_A}`)).flush(packOf(ID_A, 'Bateria 1'));
    (await request(`${LIST_URL}/${ID_B}`)).flush(packOf(ID_B, 'Bateria 2'));
    await until(() => expect(text(ID_B)).toContain('Pronta para offline'));
    expect(text(ID_A)).toContain('Pronta para offline');
    expect(await store.getPack(ID_A)).toBeDefined();
    expect(await store.getPack(ID_B)).toBeDefined();
    expect(row(ID_A).tagName).toBe('A'); // toque abre /cronometragem/:heatId
    expect(row(ID_A).getAttribute('href')).toBe(`/cronometragem/${ID_A}`);
    expect(el.textContent).not.toContain('Sem conexão');
  });

  it('bateria sem grid (grid opcional) também baixa o pacote e abre', async () => {
    const { request, until, text, row } = await setup();
    (await request(LIST_URL)).flush([heatDto(ID_A, 'Bateria 1', false)]);
    (await request(`${LIST_URL}/${ID_A}`)).flush(packOf(ID_A, 'Bateria 1'));
    await until(() => expect(text(ID_A)).toContain('Pronta para offline'));
    expect(row(ID_A).tagName).toBe('A');
  });

  it('409 GRID_PENDING / RULES_PENDING no pacote de uma bateria não derruba as outras', async () => {
    const { request, until, text, row } = await setup();
    (await request(LIST_URL)).flush([heatDto(ID_A, 'Bateria 1'), heatDto(ID_B, 'Bateria 2'), heatDto(ID_C, 'Bateria 3')]);
    (await request(`${LIST_URL}/${ID_A}`)).flush({ code: 'GRID_PENDING', message: 'x' }, CONFLICT);
    (await request(`${LIST_URL}/${ID_B}`)).flush({ code: 'RULES_PENDING', message: 'x' }, CONFLICT);
    (await request(`${LIST_URL}/${ID_C}`)).flush(packOf(ID_C, 'Bateria 3'));
    await until(() => expect(text(ID_C)).toContain('Pronta para offline'));
    expect(text(ID_A)).toContain('Grid pendente');
    expect(text(ID_B)).toContain('Regras pendentes');
    expect(row(ID_A).tagName).not.toBe('A');
    expect(row(ID_B).tagName).not.toBe('A');
  });

  it('bateria já salva que falha ao atualizar mantém o pacote salvo e mostra o horário do último download', async () => {
    const { store, request, until, text, row } = await setup({ saved: [packOf(ID_A, 'Bateria 1')] });
    const downloadedAt = (await store.getPack(ID_A))!.downloadedAt;
    (await request(LIST_URL)).flush([heatDto(ID_A, 'Bateria 1')]);
    (await request(`${LIST_URL}/${ID_A}`)).flush(null, { status: 500, statusText: 'Server Error' });
    await until(() => expect(text(ID_A)).toContain('Não foi possível atualizar'));
    expect(text(ID_A)).toContain('Pronta para offline');
    expect(row(ID_A).tagName).toBe('A');
    expect((await store.getPack(ID_A))!.downloadedAt).toBe(downloadedAt);
  });

  it('bateria nova que falha ao baixar fica "Sem dados offline" e não é clicável', async () => {
    const { request, until, text, row } = await setup();
    (await request(LIST_URL)).flush([heatDto(ID_A, 'Bateria 1')]);
    (await request(`${LIST_URL}/${ID_A}`)).error(new ProgressEvent('error'));
    await until(() => expect(text(ID_A)).toContain('Sem dados offline'));
    expect(row(ID_A).tagName).not.toBe('A');
  });

  it('online: bateria salva que sumiu da lista da API (evento encerrado) continua clicavel, com "N pendentes"', async () => {
    const { store, request, until, text, row } = await setup({ saved: [packOf(ID_A, 'Bateria 1')] });
    await store.add(localEvent({ heatId: ID_A, syncState: 'PENDING' }));
    await store.add(localEvent({ heatId: ID_A, syncState: 'PENDING' }));
    await store.add(localEvent({ heatId: ID_A, syncState: 'SYNCED' }));
    (await request(LIST_URL)).flush([heatDto(ID_B, 'Bateria 2', false)]);
    (await request(`${LIST_URL}/${ID_B}`)).flush(packOf(ID_B, 'Bateria 2'));
    await until(() => expect(text(ID_A)).toContain('2 pendentes'));
    expect(text(ID_A)).toContain('Pronta para offline');
    expect(row(ID_A).tagName).toBe('A');
    expect(row(ID_A).getAttribute('href')).toBe(`/cronometragem/${ID_A}`);
    await until(() => expect(text(ID_B)).toContain('Pronta para offline'));
  });

  it('online: pacote salvo de bateria que sumiu da lista e SEM pendentes é apagado do aparelho (não acumula)', async () => {
    const { store, request, until, rows, row } = await setup({ saved: [packOf(ID_A, 'Bateria 1'), packOf(ID_C, 'Bateria 3')] });
    await store.add(localEvent({ heatId: ID_C, syncState: 'PENDING' })); // C ainda tem o que enviar: nunca some
    await store.add(localEvent({ heatId: ID_A, syncState: 'SYNCED' }));
    (await request(LIST_URL)).flush([heatDto(ID_B, 'Bateria 2', false)]);
    await until(() => expect(rows()).toHaveLength(2));
    expect(row(ID_A)).toBeNull();
    expect(row(ID_C)).not.toBeNull();
    await vi.waitFor(async () => expect(await store.getPack(ID_A)).toBeUndefined());
    expect(await store.getPack(ID_C)).toBeDefined();
    expect(await store.eventsOf(ID_A)).toHaveLength(1); // eventos de tempo nunca são apagados
  });

  it('online: se a leitura dos pendentes falhar, não apaga nenhum pacote e mostra os que sumiram da lista', async () => {
    // Sem saber o que está pendente, apagar poderia levar o pacote de uma bateria com fila a enviar.
    const pendingRead = vi.spyOn(TimingStore.prototype, 'allPending').mockRejectedValue(new Error('IndexedDB indisponível'));
    const deletePack = vi.spyOn(TimingStore.prototype, 'deletePack');
    try {
      const { store, request, until, row } = await setup({ saved: [packOf(ID_A, 'Bateria 1')] });
      (await request(LIST_URL)).flush([heatDto(ID_B, 'Bateria 2', false)]);
      await until(() => expect(row(ID_A)).not.toBeNull());
      expect(pendingRead).toHaveBeenCalled();
      expect(deletePack).not.toHaveBeenCalled();
      expect(await store.getPack(ID_A)).toBeDefined();
    } finally {
      vi.restoreAllMocks();
    }
  });

  it('sem conexão não apaga nada (não dá para saber o que saiu da lista)', async () => {
    const { store, until, rows } = await setup({ saved: [packOf(ID_A, 'Bateria 1')], networkAvailable: false });
    await until(() => expect(rows()).toHaveLength(1));
    expect(await store.getPack(ID_A)).toBeDefined();
  });

  it('"Baixada em" no fuso do evento (America/Sao_Paulo), não no do aparelho', async () => {
    const real = Date.now;
    vi.spyOn(Date, 'now').mockReturnValue(Date.UTC(2027, 2, 13, 15, 0)); // 12:00 em São Paulo
    // Aparelho configurado em UTC (o fuso padrão do DatePipe passa a ser o do "aparelho").
    const { until, text } = await setup({
      saved: [packOf(ID_A, 'Bateria 1')],
      networkAvailable: false,
      providers: [{ provide: DATE_PIPE_DEFAULT_OPTIONS, useValue: { timezone: '+0000' } }],
    });
    Date.now = real;
    vi.restoreAllMocks();
    await until(() => expect(text(ID_A)).toContain('Baixada em 13/03 12:00'));
  });

  it('sem conexão (simulada): lista só os pacotes salvos, sem chamar a API', async () => {
    const { http, until, rows, text, el } = await setup({ saved: [packOf(ID_A, 'Bateria 1')], networkAvailable: false });
    await until(() => expect(rows()).toHaveLength(1));
    expect(text(ID_A)).toContain('Pronta para offline');
    expect(el.textContent).toContain('Sem conexão');
    http.expectNone(LIST_URL);
  });

  it('falha de rede na lista: cai para os pacotes salvos, sem quebrar', async () => {
    const { request, until, rows, text, el } = await setup({ saved: [packOf(ID_A, 'Bateria 1')] });
    (await request(LIST_URL)).error(new ProgressEvent('error'));
    await until(() => expect(rows()).toHaveLength(1));
    expect(text(ID_A)).toContain('Pronta para offline');
    expect(el.textContent).toContain('Sem conexão');
  });

  it('sessão expirada: "Entrar de novo" leva MESMO ao login (guard guestOnly real), voltando para a lista', async () => {
    const { request, until, el } = await setup({
      saved: [packOf(ID_A, 'Bateria 1')],
      routes: [{ path: 'entrar', canMatch: [guestOnly], children: [] }, { path: 'cronometragem', children: [] }],
    });
    (await request(LIST_URL)).flush(null, { status: 401, statusText: 'Unauthorized' });
    await until(() => expect(el.textContent).toContain('Sua sessão expirou'));
    Array.from(el.querySelectorAll<HTMLElement>('a, button')).find((b) => b.textContent?.trim() === 'Entrar de novo')!.click();
    const router = TestBed.inject(Router);
    await vi.waitFor(() => expect(decodeURIComponent(router.url)).toBe('/entrar?voltar=/cronometragem'));
    expect(TestBed.inject(SessionService).user()).toBeNull();
  });

  describe('Sair', () => {
    const sair = (el: HTMLElement) => Array.from(el.querySelectorAll<HTMLButtonElement>('header button')).find((b) => b.textContent?.trim() === 'Sair')!;

    it('com lançamentos MEUS ainda não enviados, bloqueia e avisa (como na tela de pista)', async () => {
      const { store, request, until, el, http } = await setup({ saved: [packOf(ID_A, 'Bateria 1')] });
      await store.add(localEvent({ heatId: ID_A, syncState: 'PENDING' }));
      await store.add(localEvent({ heatId: ID_A, syncState: 'PENDING' }));
      (await request(LIST_URL)).flush([]);
      await until(() => expect(el.textContent).toContain('2 pendentes'));
      sair(el).click();
      await vi.waitFor(() =>
        expect(TestBed.inject(ToastService).toasts().at(-1)).toMatchObject({
          tone: 'warn',
          message: 'Há 2 lançamentos ainda não enviados. Abra a bateria e espere a sincronização antes de sair.',
        }),
      );
      http.expectNone(LOGOUT_URL);
    });

    it('pendentes só de outra pessoa não bloqueiam', async () => {
      const { store, request, until, el, http } = await setup({ saved: [packOf(ID_A, 'Bateria 1')] });
      await store.add(localEvent({ heatId: ID_A, syncState: 'PENDING', createdById: '019a0000-0000-7000-8000-0000000000ff' }));
      (await request(LIST_URL)).flush([]);
      await until(() => expect(el.textContent).toContain('1 pendente'));
      sair(el).click();
      await vi.waitFor(() => expect(http.match(LOGOUT_URL)).toHaveLength(1));
    });
  });

  it('pede armazenamento persistente a cada abertura da lista (e não quebra se o navegador não suporta)', async () => {
    const persist = vi.fn().mockResolvedValue(true);
    stubStorage({ persist });
    const { request, until, rows } = await setup();
    (await request(LIST_URL)).flush([]);
    await until(() => expect(rows()).toHaveLength(0));
    expect(persist).toHaveBeenCalledTimes(1);
  });

  it('sem navigator.storage.persist: abre normalmente', async () => {
    stubStorage(undefined);
    const { request, until, el } = await setup();
    (await request(LIST_URL)).flush([]);
    await until(() => expect(el.textContent).toContain('Nenhuma bateria'));
  });
});
