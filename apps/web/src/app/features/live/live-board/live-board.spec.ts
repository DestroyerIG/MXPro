import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { ConnectivityService } from '../../../core/connectivity/connectivity.service';
import { LIVE_API_URL } from '../live-api';
import { FakeEventSource, TEST_EVENT_ID, liveEvent, liveHeat, liveRow } from '../live.testing';
import { LiveBoard, PAGE_ROTATION_MS, ROWS_PER_PAGE } from './live-board';

/** 12 pilotos, líder com 7 voltas de 10 (como no PDF). */
const ROWS = Array.from({ length: 12 }, (_, i) => liveRow(String(i + 1).padStart(2, '0'), i + 1));

describe('LiveBoard (telão)', () => {
  let http: HttpTestingController;

  async function setup() {
    TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting()] });
    http = TestBed.inject(HttpTestingController);
    const fixture = TestBed.createComponent(LiveBoard);
    // Evento publicado mais próximo de hoje → GET do evento → stream SSE com a bateria no ar.
    http.expectOne(`${LIVE_API_URL}/current`).flush({ eventId: TEST_EVENT_ID });
    await vi.advanceTimersByTimeAsync(0);
    http.expectOne(`${LIVE_API_URL}/events/${TEST_EVENT_ID}`).flush(liveEvent('h1'));
    await vi.advanceTimersByTimeAsync(0);
    const es = FakeEventSource.instances.at(-1)!;
    es.open();
    es.emit('heat', liveHeat('h1', 1, { leaderLaps: 7, rows: ROWS }));
    fixture.detectChanges();
    const el = fixture.nativeElement as HTMLElement;
    const rows = () =>
      Array.from(el.querySelectorAll('tbody tr')).map((tr) =>
        Array.from(tr.querySelectorAll('td')).map((td) => td.textContent?.trim()),
      );
    return { fixture, el, rows, stable: () => fixture.detectChanges() };
  }

  beforeEach(() => {
    vi.useFakeTimers();
    FakeEventSource.instances = [];
    vi.stubGlobal('EventSource', FakeEventSource);
  });
  afterEach(() => {
    http?.verify();
    TestBed.resetTestingModule();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('cabeçalho como no PDF: AO VIVO • MX2 - Bateria 1 e Volta 7/10', async () => {
    const { el } = await setup();
    expect(el.querySelector('h1')?.textContent?.replace(/\s+/g, ' ').trim()).toBe('AO VIVO • MX2 - Bateria 1');
    expect(el.querySelector('header p')?.textContent?.trim()).toBe('Volta 7/10');
  });

  it('colunas POS, Nº, PILOTO, VOLTAS, MELHOR, DIF. e líder com "-" em destaque', async () => {
    const { el, rows } = await setup();
    expect(Array.from(el.querySelectorAll('thead th')).map((th) => th.textContent?.trim())).toEqual([
      'POS', 'Nº', 'PILOTO', 'VOLTAS', 'MELHOR', 'DIF.',
    ]);
    const [leader, second] = rows();
    expect(leader[0]).toBe('1');
    expect(leader[5]).toBe('-');
    expect(leader[4]).toBe('1:12.431');
    expect(second[5]).toBe('+1.2');
    expect(el.querySelector('tbody tr')?.className).toContain('bg-live-leader');
  });

  it(`mostra no máximo ${ROWS_PER_PAGE} linhas e roda as páginas sozinho`, async () => {
    const { el, rows, stable } = await setup();
    expect(rows()).toHaveLength(ROWS_PER_PAGE);
    expect(el.querySelector('footer')?.textContent).toContain('1/2');

    await vi.advanceTimersByTimeAsync(PAGE_ROTATION_MS);
    stable();
    expect(rows()[0][0]).toBe('11');
    expect(el.querySelector('footer')?.textContent).toContain('2/2');
  });

  it('sem patrocinadores configurados, mostra o espaço reservado', async () => {
    const { el } = await setup();
    expect(el.querySelector('footer')?.textContent).toContain('Patrocinadores: espaço para logos do evento');
  });

  it('sem conexão, mantém a classificação e avisa que está desatualizada', async () => {
    const { el, rows, stable } = await setup();
    TestBed.inject(ConnectivityService).simulateOffline.set(true);
    stable();
    expect(el.querySelector('[role="status"]')?.textContent).toContain('Sem conexão');
    expect(rows().length).toBeGreaterThan(0);
    TestBed.inject(ConnectivityService).simulateOffline.set(false);
  });

  it('nada de dados pessoais além de nº, nome e equipe', async () => {
    const { el } = await setup();
    expect(el.textContent).not.toMatch(/@|CPF|\(\d{2}\)/);
  });
});
