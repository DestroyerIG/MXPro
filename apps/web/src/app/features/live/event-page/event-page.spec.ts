import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { ApplicationRef, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Router, provideRouter, withComponentInputBinding } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import { CURRENT_RETRY_MS } from '../current-event';
import type { LiveDayDto, LiveEventDto, LiveHeatDto, LiveHeatSummaryDto, LiveRowDto } from '@mxpro/shared';
import { LIVE_API_URL } from '../live-api';
import { HEAT_RETRY_MS, LiveFeed } from '../live-feed.service';
import liveRoutes from '../live.routes';
import { FakeEventSource, TEST_EVENT_ID, enduroDay, liveEvent, liveHeat, liveRow } from '../live.testing';
import { DAY_REFETCH_DEBOUNCE_MS, DAY_RETRY_MS, EventPage } from './event-page';

/** 05/12/2026 13:00 UTC = 10:00 em São Paulo. */
const SCHEDULED_UTC = Date.UTC(2026, 11, 5, 13, 0);

function summary(id: string, overrides: Partial<LiveHeatSummaryDto> = {}): LiveHeatSummaryDto {
  return {
    id,
    name: `Bateria ${id.slice(1)}`,
    status: 'SCHEDULED',
    scheduledAt: SCHEDULED_UTC,
    startedAt: null,
    day: '2026-12-05',
    categoryIds: ['mx2'],
    version: 1,
    ...overrides,
  };
}

/** Bateria com duas categorias (MX1 e MX2), cada uma com suas linhas. */
function twoCategoryHeat(id: string, version: number, mx1Rows: LiveRowDto[], mx2Rows: LiveRowDto[]): LiveHeatDto {
  const dto = liveHeat(id, version, { rows: mx2Rows });
  return {
    ...dto,
    categories: [
      { categoryId: 'mx1', categoryName: 'MX1', leaderLaps: 4, totalLaps: 10, rows: mx1Rows, unavailable: false, official: null },
      ...dto.categories,
    ],
  };
}

const DAY: LiveDayDto = {
  categoryId: 'mx2',
  day: '2026-12-05',
  heatIds: ['h1'],
  provisional: true,
  official: null,
  rows: [
    {
      position: 1,
      raceNumber: '27',
      displayName: 'Piloto 27',
      team: null,
      totalPoints: 25,
      heats: [{ heatId: 'h1', status: 'CLASSIFIED', position: 1, points: 25 }],
    },
  ],
};

/** LiveFeed de mentira: a página só lê signals e chama métodos, então o teste controla tudo por aqui. */
class FakeFeed {
  readonly event = signal<LiveEventDto | null>(null);
  readonly heats = signal<ReadonlyMap<string, LiveHeatDto>>(new Map());
  readonly onAirHeatId = signal<string | null>(null);
  readonly stale = signal(false);
  readonly mode = signal<'sse' | 'polling'>('sse');
  readonly officialChanged = signal<{ categoryId: string; day: string } | null>(null);
  readonly dayChanged = signal<{ categoryId: string; day: string } | null>(null);
  readonly connect = vi.fn();
  readonly loadHeat = vi.fn(async (_heatId: string): Promise<void> => undefined);
  readonly loadDay = vi.fn(async (_categoryId: string, _day?: string) => DAY);

  setHeats(...dtos: LiveHeatDto[]): void {
    this.heats.set(new Map(dtos.map((d) => [d.heat.id, d])));
  }
}

describe('EventPage (página pública ao vivo)', () => {
  let feed: FakeFeed;

  async function setup(event: LiveEventDto, heats: LiveHeatDto[] = []) {
    feed = new FakeFeed();
    TestBed.overrideComponent(EventPage, { set: { providers: [{ provide: LiveFeed, useValue: feed }] } });
    const fixture = TestBed.createComponent(EventPage);
    fixture.componentRef.setInput('eventId', TEST_EVENT_ID);
    feed.event.set(event);
    feed.onAirHeatId.set(event.onAirHeatId);
    feed.setHeats(...heats);
    await fixture.whenStable();
    const el = fixture.nativeElement as HTMLElement;
    const text = () => el.textContent?.replace(/\s+/g, ' ') ?? '';
    const mainRows = () =>
      Array.from(el.querySelectorAll('[data-testid="main-heat"] tbody tr')).map((tr) =>
        Array.from(tr.querySelectorAll('td')).map((td) => td.textContent?.replace(/\s+/g, ' ').trim()),
      );
    const tabs = (label: string) =>
      Array.from(el.querySelectorAll(`[role="tablist"][aria-label="${label}"] [role="tab"]`)) as HTMLButtonElement[];
    return { fixture, el, text, mainRows, tabs };
  }

  afterEach(() => TestBed.resetTestingModule());

  it('conecta o feed ao evento da rota', async () => {
    await setup(liveEvent(null));
    expect(feed.connect).toHaveBeenCalledWith(TEST_EVENT_ID);
  });

  it('cabeçalho com nome, local e o selo AO VIVO quando há bateria em andamento', async () => {
    const { text } = await setup(
      liveEvent('h1', { heats: [summary('h1', { status: 'IN_PROGRESS', startedAt: 1 })] }),
      [liveHeat('h1', 1)],
    );
    expect(text()).toContain('Copa Verão de Motocross – Etapa 2');
    expect(text()).toContain('Pista Exemplo · Cidade/SP');
    expect(text()).toContain('AO VIVO');
  });

  it('sem bateria em andamento, não mostra o selo AO VIVO', async () => {
    const { text } = await setup(liveEvent(null, { heats: [summary('h1')] }));
    expect(text()).not.toContain('AO VIVO');
  });

  it('o selo segue o status do stream, não o resumo inicial do evento', async () => {
    // O resumo veio antes da largada (SCHEDULED); o stream já mandou a bateria em andamento.
    const { text } = await setup(liveEvent('h1', { heats: [summary('h1')] }), [liveHeat('h1', 1)]);
    expect(text()).toContain('AO VIVO');
  });

  it('as abas de categoria trocam a tabela', async () => {
    const event = liveEvent('h1', {
      categories: [
        { id: 'mx1', name: 'MX1', modality: 'MOTOCROSS' },
        { id: 'mx2', name: 'MX2', modality: 'MOTOCROSS' },
      ],
      heats: [summary('h1', { status: 'IN_PROGRESS', startedAt: 1, categoryIds: ['mx1', 'mx2'] })],
    });
    const { fixture, mainRows, tabs } = await setup(event, [
      twoCategoryHeat('h1', 1, [liveRow('11', 1)], [liveRow('27', 1), liveRow('33', 2)]),
    ]);
    expect(tabs('Categorias').map((t) => t.textContent?.trim())).toEqual(['MX1', 'MX2']);
    expect(mainRows().map((r) => r[1])).toEqual(['11']);

    tabs('Categorias')[1].click();
    await fixture.whenStable();
    expect(mainRows().map((r) => r[1])).toEqual(['27', '33']);
  });

  it('tabela POS / Nº / PILOTO / VOLTAS / MELHOR / DIF. com "Volta X/Y"', async () => {
    const { el, mainRows, text } = await setup(
      liveEvent('h1', { heats: [summary('h1', { status: 'IN_PROGRESS', startedAt: 1 })] }),
      [liveHeat('h1', 1, { leaderLaps: 7, rows: [liveRow('27', 1), liveRow('33', 2)] })],
    );
    const head = Array.from(el.querySelectorAll('[data-testid="main-heat"] thead th')).map((th) => th.textContent?.trim());
    expect(head).toEqual(['POS', 'Nº', 'PILOTO', 'VOLTAS', 'MELHOR', 'DIF.']);
    expect(mainRows()[0]).toEqual(['1', '27', 'Piloto 27', '3', '1:12.431', '-']);
    expect(mainRows()[1][5]).toBe('+1.2');
    expect(text()).toContain('Volta 7/10');
  });

  it('sem número de voltas na regra, mostra "X voltas"', async () => {
    const dto = liveHeat('h1', 1, { leaderLaps: 5 });
    dto.categories[0].totalLaps = null;
    const { text } = await setup(
      liveEvent('h1', { heats: [summary('h1', { status: 'IN_PROGRESS', startedAt: 1 })] }),
      [dto],
    );
    expect(text()).toContain('5 voltas');
  });

  it('DSQ, NC e DNS aparecem na coluna POS', async () => {
    const rows: LiveRowDto[] = [
      liveRow('27', 1),
      { ...liveRow('33', null), status: 'DSQ' },
      { ...liveRow('41', null), status: 'NOT_CLASSIFIED' },
      { ...liveRow('52', null), status: 'DNS' },
    ];
    const { mainRows } = await setup(
      liveEvent('h1', { heats: [summary('h1', { status: 'IN_PROGRESS', startedAt: 1 })] }),
      [liveHeat('h1', 1, { rows })],
    );
    expect(mainRows().map((r) => r[0])).toEqual(['1', 'DSQ', 'NC', 'DNS']);
  });

  it('sem largada: "Aguardando largada · previsto 10:00" no fuso do evento (horário guardado em UTC)', async () => {
    const { text } = await setup(liveEvent(null, { heats: [summary('h1')] }));
    expect(text()).toContain('Aguardando largada · previsto 10:00');
  });

  it('sem bateria no ar da categoria, mostra a próxima bateria dela', async () => {
    const event = liveEvent(null, {
      heats: [summary('h1', { status: 'FINISHED', startedAt: 1 }), summary('h2', { scheduledAt: SCHEDULED_UTC + 3_600_000 })],
    });
    const { el } = await setup(event);
    const main = el.querySelector('[data-testid="main-heat"]')?.textContent?.replace(/\s+/g, ' ');
    expect(main).toContain('Bateria 2');
    expect(main).toContain('previsto 11:00');
  });

  it('bateria sem horário (ainda sem dia) aparece na aba da categoria', async () => {
    const { el } = await setup(liveEvent(null, { heats: [summary('h1', { scheduledAt: null, day: null })] }));
    const main = el.querySelector('[data-testid="main-heat"]')?.textContent?.replace(/\s+/g, ' ');
    expect(main).toContain('Bateria 1');
    expect(main).toContain('Aguardando largada · sem horário previsto');
  });

  it('bateria sem dia no resumo, mas com dia no stream, fica no dia do stream', async () => {
    const event = liveEvent(null, {
      days: ['2026-12-05', '2026-12-06'],
      heats: [summary('h1', { day: '2026-12-05', status: 'FINISHED', startedAt: 1 }), summary('h2', { scheduledAt: null, day: null })],
    });
    const streamed = liveHeat('h2', 1, { rows: [liveRow('77', 1)] });
    streamed.heat.day = '2026-12-06';
    const { fixture, el, tabs, mainRows } = await setup(event, [streamed]);
    tabs('Dia da prova')[0].click();
    await fixture.whenStable();
    expect(el.querySelector('[data-testid="main-heat"]')?.textContent).not.toContain('Bateria 2');

    tabs('Dia da prova')[1].click();
    await fixture.whenStable();
    expect(mainRows().map((r) => r[1])).toEqual(['77']);
  });

  it('evento sem nenhum dia ainda mostra as abas e as baterias', async () => {
    const event = liveEvent(null, {
      days: [],
      categories: [
        { id: 'mx1', name: 'MX1', modality: 'MOTOCROSS' },
        { id: 'mx2', name: 'MX2', modality: 'MOTOCROSS' },
      ],
      heats: [summary('h1', { scheduledAt: null, day: null, categoryIds: ['mx1', 'mx2'] })],
    });
    const { el, tabs } = await setup(event);
    expect(tabs('Dia da prova')).toHaveLength(0);
    expect(tabs('Categorias').map((t) => t.textContent?.trim())).toEqual(['MX1', 'MX2']);
    expect(el.querySelector('[data-testid="main-heat"]')?.textContent).toContain('Bateria 1');
  });

  it('categoria sem linhas mostra "Aguardando grid"', async () => {
    const { text } = await setup(
      liveEvent('h1', { heats: [summary('h1', { status: 'IN_PROGRESS', startedAt: 1 })] }),
      [liveHeat('h1', 1, { rows: [] })],
    );
    expect(text()).toContain('Aguardando grid');
  });

  it('categoria com config inválida mostra "Classificação indisponível"', async () => {
    const dto = liveHeat('h1', 1);
    dto.categories[0].unavailable = true;
    const { text } = await setup(
      liveEvent('h1', { heats: [summary('h1', { status: 'IN_PROGRESS', startedAt: 1 })] }),
      [dto],
    );
    expect(text()).toContain('Classificação indisponível');
  });

  it(`bateria principal que falhou no GET é buscada de novo depois de ${HEAT_RETRY_MS / 1000} s`, async () => {
    vi.useFakeTimers();
    try {
      const event = liveEvent('h2', {
        heats: [summary('h1', { status: 'IN_PROGRESS', startedAt: 1 }), summary('h2', { status: 'IN_PROGRESS', startedAt: 2 })],
      });
      feed = new FakeFeed();
      feed.loadHeat.mockRejectedValueOnce(new Error('offline'));
      TestBed.overrideComponent(EventPage, { set: { providers: [{ provide: LiveFeed, useValue: feed }] } });
      const fixture = TestBed.createComponent(EventPage);
      fixture.componentRef.setInput('eventId', TEST_EVENT_ID);
      feed.event.set(event);
      feed.onAirHeatId.set('h1'); // a h1 está no ar, mas a classificação dela ainda não chegou
      fixture.detectChanges();
      await vi.advanceTimersByTimeAsync(0);
      expect(feed.loadHeat).toHaveBeenCalledTimes(1);

      await vi.advanceTimersByTimeAsync(HEAT_RETRY_MS - 1);
      fixture.detectChanges();
      expect(feed.loadHeat).toHaveBeenCalledTimes(1);

      await vi.advanceTimersByTimeAsync(1);
      fixture.detectChanges();
      expect(feed.loadHeat).toHaveBeenCalledTimes(2);
      expect(feed.loadHeat).toHaveBeenLastCalledWith('h1');

      feed.setHeats(liveHeat('h1', 1, { rows: [liveRow('42', 1)] }));
      fixture.detectChanges();
      const main = (fixture.nativeElement as HTMLElement).querySelector('[data-testid="main-heat"] tbody');
      expect(main?.textContent).toContain('42');
    } finally {
      vi.useRealTimers();
    }
  });

  it('baterias encerradas ficam recolhidas e são buscadas ao abrir', async () => {
    const event = liveEvent('h2', {
      heats: [
        summary('h1', { status: 'FINISHED', startedAt: 1 }),
        summary('h2', { status: 'IN_PROGRESS', startedAt: 2 }),
      ],
    });
    const { el, fixture } = await setup(event, [liveHeat('h2', 1)]);
    const details = el.querySelector('details') as HTMLDetailsElement;
    expect(details.open).toBe(false);
    expect(details.querySelector('summary')?.textContent).toContain('Bateria 1');

    details.open = true;
    details.dispatchEvent(new Event('toggle'));
    expect(feed.loadHeat).toHaveBeenCalledWith('h1');

    feed.setHeats(liveHeat('h2', 1), liveHeat('h1', 3, { rows: [liveRow('99', 1)], finished: true }));
    await fixture.whenStable();
    expect(details.querySelector('tbody')?.textContent).toContain('99');
  });

  it('o seletor de dia só aparece com mais de um dia', async () => {
    const one = await setup(liveEvent(null, { heats: [summary('h1')] }));
    expect(one.tabs('Dia da prova')).toHaveLength(0);
    TestBed.resetTestingModule();

    const two = await setup(
      liveEvent(null, {
        days: ['2026-12-05', '2026-12-06'],
        heats: [summary('h1'), summary('h2', { day: '2026-12-06' })],
      }),
    );
    expect(two.tabs('Dia da prova').map((t) => t.textContent?.trim())).toEqual(['Sábado, 05/12', 'Domingo, 06/12']);

    two.tabs('Dia da prova')[1].click();
    await two.fixture.whenStable();
    expect(two.el.querySelector('[data-testid="main-heat"]')?.textContent).toContain('Bateria 2');
    expect(feed.loadDay).toHaveBeenLastCalledWith('mx2', '2026-12-06');
  });

  it('geral do dia com pontos por bateria, TOTAL e o selo "Provisório"', async () => {
    const { el, fixture } = await setup(
      liveEvent('h1', { heats: [summary('h1', { status: 'IN_PROGRESS', startedAt: 1 })] }),
      [liveHeat('h1', 1)],
    );
    await vi.waitFor(() => expect(feed.loadDay).toHaveBeenCalledWith('mx2', '2026-12-05'));
    await fixture.whenStable();
    const day = el.querySelector('[data-testid="day-standings"]') as HTMLElement;
    expect(day.textContent).toContain('Provisório');
    expect(Array.from(day.querySelectorAll('thead th')).map((th) => th.textContent?.trim())).toEqual([
      'POS', 'Nº', 'PILOTO', 'Bateria 1', 'TOTAL',
    ]);
    expect(Array.from(day.querySelectorAll('tbody td')).map((td) => td.textContent?.trim())).toEqual([
      '1', '27', 'Piloto 27', '25', '25',
    ]);
  });

  /**
   * Relógio falso só depois do `setup` (que espera a página estabilizar com timers reais).
   * `tick` avança o relógio e deixa o Angular rodar effects e o `resource`.
   */
  async function fakeClock(fixture: { detectChanges(): void }) {
    vi.useFakeTimers();
    return async (ms: number) => {
      fixture.detectChanges();
      await vi.advanceTimersByTimeAsync(ms);
      fixture.detectChanges();
      await vi.advanceTimersByTimeAsync(0);
    };
  }

  it('passagem, penalidade ou DSQ depois da bandeirada busca a geral do dia de novo; volta de bateria em prova não', async () => {
    // Bandeirada já dada (FINISHED), mas o pelotão ainda completa a última volta.
    const flagged = (version: number, row: LiveRowDto) => liveHeat('h1', version, { rows: [row], finished: true });
    const { fixture } = await setup(
      liveEvent('h1', {
        heats: [summary('h1', { status: 'FINISHED', startedAt: 1 }), summary('h2', { status: 'IN_PROGRESS', startedAt: 2 })],
      }),
      [flagged(1, liveRow('27', 1)), liveHeat('h2', 1)],
    );
    await vi.waitFor(() => expect(feed.loadDay).toHaveBeenCalledTimes(1));
    const tick = await fakeClock(fixture);
    try {
      // Uma passagem depois da bandeirada: mais uma volta para o 27.
      feed.setHeats(flagged(2, { ...liveRow('27', 1), laps: 4 }), liveHeat('h2', 1));
      await tick(DAY_REFETCH_DEBOUNCE_MS);
      expect(feed.loadDay).toHaveBeenCalledTimes(2);

      // Penalidade e depois DSQ lançadas depois da bandeirada.
      feed.setHeats(flagged(3, { ...liveRow('27', 1), laps: 4, penaltyMs: 10_000 }), liveHeat('h2', 1));
      await tick(DAY_REFETCH_DEBOUNCE_MS);
      expect(feed.loadDay).toHaveBeenCalledTimes(3);
      feed.setHeats(flagged(4, { ...liveRow('27', null), laps: 4, status: 'DSQ' }), liveHeat('h2', 1));
      await tick(DAY_REFETCH_DEBOUNCE_MS);
      expect(feed.loadDay).toHaveBeenCalledTimes(4);

      // Só a versão subiu (TTL no polling), conteúdo igual: não busca.
      feed.setHeats(flagged(5, { ...liveRow('27', null), laps: 4, status: 'DSQ' }), liveHeat('h2', 1));
      await tick(DAY_REFETCH_DEBOUNCE_MS);
      // Uma volta da bateria em prova: também não (seria um GET por espectador a cada lote).
      feed.setHeats(flagged(5, { ...liveRow('27', null), laps: 4, status: 'DSQ' }), liveHeat('h2', 2, { leaderLaps: 4 }));
      await tick(DAY_REFETCH_DEBOUNCE_MS);
      expect(feed.loadDay).toHaveBeenCalledTimes(4);
    } finally {
      vi.useRealTimers();
    }
  });

  it(`passagens em rajada depois da bandeirada viram um GET só, ${DAY_REFETCH_DEBOUNCE_MS / 1000} s depois da última`, async () => {
    const flagged = (version: number, laps27: number, laps33: number) =>
      liveHeat('h1', version, { rows: [{ ...liveRow('27', 1), laps: laps27 }, { ...liveRow('33', 2), laps: laps33 }], finished: true });
    const { fixture } = await setup(
      liveEvent('h1', { heats: [summary('h1', { status: 'FINISHED', startedAt: 1 })] }),
      [flagged(1, 3, 3)],
    );
    await vi.waitFor(() => expect(feed.loadDay).toHaveBeenCalledTimes(1));
    const tick = await fakeClock(fixture);
    try {
      // Três cruzamentos com 500 ms entre si: nenhum GET no meio da rajada.
      feed.setHeats(flagged(2, 4, 3));
      await tick(500);
      feed.setHeats(flagged(3, 4, 4));
      await tick(500);
      feed.setHeats(flagged(4, 5, 4));
      await tick(DAY_REFETCH_DEBOUNCE_MS - 1);
      expect(feed.loadDay).toHaveBeenCalledTimes(1);
      // O GET sai uma vez, com o estado depois do último cruzamento.
      await tick(1);
      expect(feed.loadDay).toHaveBeenCalledTimes(2);
      await tick(DAY_REFETCH_DEBOUNCE_MS * 2);
      expect(feed.loadDay).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it('a bandeirada (mudança de status) busca a geral do dia na hora, sem esperar o agrupamento', async () => {
    const event = (status: LiveHeatSummaryDto['status']) =>
      liveEvent('h1', { heats: [summary('h1', { status, startedAt: 1 })] });
    const { fixture } = await setup(event('IN_PROGRESS'), [liveHeat('h1', 1)]);
    await vi.waitFor(() => expect(feed.loadDay).toHaveBeenCalledTimes(1));
    const tick = await fakeClock(fixture);
    try {
      feed.setHeats(liveHeat('h1', 2, { finished: true }));
      await tick(0);
      expect(feed.loadDay).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it('a geral do dia continua na tela enquanto recarrega (não pisca)', async () => {
    const flagged = (version: number, laps: number) =>
      liveHeat('h1', version, { rows: [{ ...liveRow('27', 1), laps }], finished: true });
    const { el, fixture } = await setup(
      liveEvent('h1', { heats: [summary('h1', { status: 'FINISHED', startedAt: 1 })] }),
      [flagged(1, 3)],
    );
    await vi.waitFor(() => expect(feed.loadDay).toHaveBeenCalledTimes(1));
    await fixture.whenStable();
    expect(el.querySelector('[data-testid="day-standings"]')).not.toBeNull();

    let resolve: (dto: LiveDayDto) => void = () => undefined;
    feed.loadDay.mockImplementationOnce(() => new Promise<LiveDayDto>((r) => (resolve = r)));
    const tick = await fakeClock(fixture);
    try {
      feed.setHeats(flagged(2, 4));
      await tick(DAY_REFETCH_DEBOUNCE_MS);
      expect(feed.loadDay).toHaveBeenCalledTimes(2);
      expect(el.querySelector('[data-testid="day-standings"]')?.textContent).toContain('Piloto 27');
    } finally {
      vi.useRealTimers();
    }

    resolve({ ...DAY, rows: [{ ...DAY.rows[0], displayName: 'Piloto Novo' }] });
    await fixture.whenStable();
    expect(el.querySelector('[data-testid="day-standings"]')?.textContent).toContain('Piloto Novo');
  });

  it('a geral do dia de outra categoria não fica na tela enquanto a nova carrega', async () => {
    const event = liveEvent('h1', {
      categories: [
        { id: 'mx1', name: 'MX1', modality: 'MOTOCROSS' },
        { id: 'mx2', name: 'MX2', modality: 'MOTOCROSS' },
      ],
      heats: [summary('h1', { status: 'IN_PROGRESS', startedAt: 1, categoryIds: ['mx1', 'mx2'] })],
    });
    const { el, fixture, tabs } = await setup(event, [twoCategoryHeat('h1', 1, [liveRow('11', 1)], [liveRow('27', 1)])]);
    feed.loadDay.mockImplementation(async (categoryId: string) => ({ ...DAY, categoryId }));
    tabs('Categorias')[1].click();
    await fixture.whenStable();
    feed.loadDay.mockImplementationOnce(() => new Promise<LiveDayDto>(() => undefined)); // nunca chega
    tabs('Categorias')[0].click();
    fixture.detectChanges();
    expect(el.querySelector('[data-testid="day-standings"]')).toBeNull();
  });

  it('em polling, o status do resumo (mais novo) vence o da classificação guardada', async () => {
    // A bandeirada veio pelo GET do evento; a classificação guardada de h1 ainda é de antes.
    const event = liveEvent('h1', { heats: [summary('h1', { status: 'FINISHED', startedAt: 1 })] });
    const polling = await setup(event, [liveHeat('h1', 1)]);
    feed.mode.set('polling');
    await polling.fixture.whenStable();
    expect(polling.el.querySelector('[data-testid="main-heat"]')?.textContent).toContain('Encerrada');
    expect(polling.text()).not.toContain('AO VIVO');
    TestBed.resetTestingModule();

    // Em SSE, a classificação do stream é a mais nova: ela vence.
    const sse = await setup(event, [liveHeat('h1', 1)]);
    expect(sse.el.querySelector('[data-testid="main-heat"]')?.textContent).toContain('Em prova');
  });

  describe('resultado oficial', () => {
    const PDF_URL = `${LIVE_API_URL}/events/${TEST_EVENT_ID}/official/mx2/2026-12-05.pdf`;
    const OFFICIAL_DAY: LiveDayDto = { ...DAY, provisional: false, official: { revision: 1, officializedAt: 1 } };
    const finishedEvent = (overrides: Partial<LiveEventDto> = {}) =>
      liveEvent('h1', { heats: [summary('h1', { status: 'FINISHED', startedAt: 1 })], ...overrides });
    const dayBox = (el: HTMLElement) => el.querySelector('[data-testid="day-standings"]') as HTMLElement;
    const pdfLink = (el: HTMLElement) =>
      Array.from(dayBox(el).querySelectorAll('a')).find((a) => a.textContent?.includes('Baixar resultado oficial (PDF)'));

    it('`official` da categoria e do dia em tela: busca a geral na hora; selo "Oficial · Revisão 1" e o link do PDF', async () => {
      const { el, fixture } = await setup(finishedEvent(), [liveHeat('h1', 1, { finished: true })]);
      await vi.waitFor(() => expect(feed.loadDay).toHaveBeenCalledTimes(1));
      await fixture.whenStable();
      expect(dayBox(el).textContent).toContain('Provisório');
      expect(pdfLink(el)).toBeUndefined();

      feed.loadDay.mockResolvedValue(OFFICIAL_DAY);
      const tick = await fakeClock(fixture);
      try {
        feed.officialChanged.set({ categoryId: 'mx2', day: '2026-12-05' });
        await tick(0); // sem o agrupamento de 2 s
        expect(feed.loadDay).toHaveBeenCalledTimes(2);
      } finally {
        vi.useRealTimers();
      }
      await fixture.whenStable();
      expect(dayBox(el).textContent).toContain('Oficial · Revisão 1');
      expect(dayBox(el).textContent).not.toContain('Provisório');
      const link = pdfLink(el);
      expect(link?.getAttribute('href')).toBe(PDF_URL);
      expect(link?.hasAttribute('download')).toBe(true);

      // Reaberto: novo `official`, agora a geral do dia volta sem revisão oficial.
      feed.loadDay.mockResolvedValue({ ...DAY, provisional: false, official: null });
      feed.officialChanged.set({ categoryId: 'mx2', day: '2026-12-05' });
      await vi.waitFor(() => expect(feed.loadDay).toHaveBeenCalledTimes(3));
      await fixture.whenStable();
      expect(dayBox(el).textContent).toContain('Provisório');
      expect(dayBox(el).textContent).not.toContain('Oficial');
      expect(pdfLink(el)).toBeUndefined();
    });

    it('`official` de outra categoria ou de outro dia não busca a geral de novo', async () => {
      const { fixture } = await setup(finishedEvent(), [liveHeat('h1', 1, { finished: true })]);
      await vi.waitFor(() => expect(feed.loadDay).toHaveBeenCalledTimes(1));
      feed.officialChanged.set({ categoryId: 'mx1', day: '2026-12-05' });
      await fixture.whenStable();
      feed.officialChanged.set({ categoryId: 'mx2', day: '2026-12-06' });
      await fixture.whenStable();
      expect(feed.loadDay).toHaveBeenCalledTimes(1);
    });

    it('a revisão oficial nova no resumo do evento (polling) também busca a geral na hora', async () => {
      const { fixture } = await setup(finishedEvent(), [liveHeat('h1', 1, { finished: true })]);
      await vi.waitFor(() => expect(feed.loadDay).toHaveBeenCalledTimes(1));
      const tick = await fakeClock(fixture);
      try {
        feed.event.set(finishedEvent({ officials: [{ categoryId: 'mx2', day: '2026-12-05', revision: 1 }] }));
        await tick(0);
        expect(feed.loadDay).toHaveBeenCalledTimes(2);
      } finally {
        vi.useRealTimers();
      }
    });

    it('bateria de categoria oficial mostra o selo da revisão no cabeçalho da tabela', async () => {
      const dto = liveHeat('h1', 1, { finished: true });
      dto.categories[0].official = { revision: 2 };
      const { el } = await setup(
        liveEvent('h1', { heats: [summary('h1', { status: 'FINISHED', startedAt: 1 })] }),
        [dto],
      );
      expect(el.querySelector('[data-testid="main-heat"]')?.textContent).toContain('Oficial · Revisão 2');
    });
  });

  it(`erro na geral do dia: avisa e tenta de novo em ${DAY_RETRY_MS / 1000} s`, async () => {
    const { el, fixture } = await setup(
      liveEvent('h1', { heats: [summary('h1', { status: 'FINISHED', startedAt: 1 })] }),
      [liveHeat('h1', 1, { finished: true })],
    );
    await vi.waitFor(() => expect(feed.loadDay).toHaveBeenCalledTimes(1));
    // Uma passagem depois da bandeirada pede a geral de novo, e essa busca falha.
    feed.loadDay.mockRejectedValueOnce(new Error('500'));
    const tick = await fakeClock(fixture);
    try {
      feed.setHeats(liveHeat('h1', 2, { finished: true, rows: [{ ...liveRow('27', 1), laps: 9 }] }));
      await tick(DAY_REFETCH_DEBOUNCE_MS);
      expect(feed.loadDay).toHaveBeenCalledTimes(2);
      expect(el.querySelector('[role="alert"]')?.textContent).toContain('Não foi possível carregar a geral do dia.');
      // A última geral que chegou continua na tela.
      expect(el.querySelector('[data-testid="day-standings"]')?.textContent).toContain('Piloto 27');
      await tick(DAY_RETRY_MS - 1);
      expect(feed.loadDay).toHaveBeenCalledTimes(2);
      await tick(1);
      expect(feed.loadDay).toHaveBeenCalledTimes(3);
    } finally {
      vi.useRealTimers();
    }
    await fixture.whenStable();
    expect(el.textContent).not.toContain('Não foi possível carregar a geral do dia.');
  });

  it('erro já na primeira busca da geral do dia também aparece', async () => {
    feed = new FakeFeed();
    feed.loadDay.mockRejectedValue(new Error('500'));
    TestBed.overrideComponent(EventPage, { set: { providers: [{ provide: LiveFeed, useValue: feed }] } });
    const fixture = TestBed.createComponent(EventPage);
    fixture.componentRef.setInput('eventId', TEST_EVENT_ID);
    feed.event.set(liveEvent('h1', { heats: [summary('h1', { status: 'FINISHED', startedAt: 1 })] }));
    feed.setHeats(liveHeat('h1', 1, { finished: true }));
    await vi.waitFor(() => expect(feed.loadDay).toHaveBeenCalledTimes(1));
    await fixture.whenStable();
    const el = fixture.nativeElement as HTMLElement;
    expect(el.querySelector('[role="alert"]')?.textContent).toContain('Não foi possível carregar a geral do dia.');
  });

  it('enquanto o evento carrega, o conteúdo é só "Carregando…" (nenhum aviso de bateria)', async () => {
    feed = new FakeFeed();
    TestBed.overrideComponent(EventPage, { set: { providers: [{ provide: LiveFeed, useValue: feed }] } });
    const fixture = TestBed.createComponent(EventPage);
    fixture.componentRef.setInput('eventId', TEST_EVENT_ID);
    await fixture.whenStable();
    const main = () => (fixture.nativeElement as HTMLElement).querySelector('main')?.textContent?.replace(/\s+/g, ' ').trim();
    // Igualdade exata: qualquer outro texto (ex.: "Aguarde a próxima bateria") no lugar ou junto falha.
    expect(main()).toBe('Carregando…');

    feed.event.set(liveEvent(null));
    await fixture.whenStable();
    expect(main()).not.toContain('Carregando…');
  });

  it('avisa quando os dados podem estar desatualizados', async () => {
    const dto = liveHeat('h1', 1);
    dto.updatedAt = Date.UTC(2026, 11, 5, 13, 4, 5); // 10:04:05 em São Paulo
    const { fixture, text } = await setup(
      liveEvent('h1', { heats: [summary('h1', { status: 'IN_PROGRESS', startedAt: 1 })] }),
      [dto],
    );
    expect(text()).not.toContain('Sem conexão');
    feed.stale.set(true);
    await fixture.whenStable();
    expect(text()).toContain('Sem conexão. Classificação atualizada às 10:04:05; reconectando…');
  });
  describe('categoria de enduro (sem bateria)', () => {
    const ENDURO_EVENT = (overrides: Partial<LiveEventDto> = {}) =>
      liveEvent(null, { categories: [{ id: 'mx2', name: 'MX2', modality: 'MOTOCROSS' }, { id: 'end', name: 'Enduro', modality: 'ENDURO' }], heats: [summary('h1')], ...overrides });

    /** Abre a aba Enduro com a geral `dto` vindo do servidor. */
    async function openEnduro(event: LiveEventDto, dto: LiveDayDto = enduroDay()) {
      const page = await setup(event);
      feed.loadDay.mockImplementation(async () => dto);
      page.tabs('Categorias')[1].click();
      await TestBed.inject(ApplicationRef).whenStable();
      const rows = () =>
        Array.from(page.el.querySelectorAll('[data-testid="enduro-official"] tbody tr')).map((tr) =>
          Array.from(tr.querySelectorAll('td')).map((td) => td.textContent?.trim()),
        );
      return { ...page, rows };
    }

    it('sem oficial: classificação provisória dos tempos digitados, sem link do PDF', async () => {
      const { el, text, rows } = await openEnduro(ENDURO_EVENT());
      expect(feed.loadDay).toHaveBeenLastCalledWith('end', '2026-12-05');
      expect(text()).toContain('Provisório');
      expect(el.querySelector('[data-testid="enduro-official"] a')).toBeNull();
      // Penalidade de CH em alguém: a coluna aparece. Quem não completou: NC, sem total nem diferença.
      expect(rows()).toEqual([
        ['1', '7', 'Ana Souza', '1:00.000', '1:01.500', '-', '2:01.500', '-'],
        ['2', '9', 'Bia Lima', '1:02.000', '1:04.000', '+30 s', '2:36.000', '+34.5'],
        ['NC', '11', 'Caio Reis', '1:03.000', '-', '-', '-', '-'],
      ]);
      expect(text()).toContain('NC = não completou');
      expect(el.querySelector('[data-testid="main-heat"]')).toBeNull();
    });

    it('oficializada: selo Oficial e o link "Resultado oficial (PDF)"', async () => {
      const { el, text } = await openEnduro(
        ENDURO_EVENT({ officials: [{ categoryId: 'end', day: '2026-12-05', revision: 1 }] }),
        enduroDay({ provisional: false, official: { revision: 1, officializedAt: 1 } }),
      );
      const link = el.querySelector<HTMLAnchorElement>('[data-testid="enduro-official"] a')!;
      expect(link.textContent).toContain('Resultado oficial (PDF)');
      expect(link.getAttribute('href')).toBe(`${LIVE_API_URL}/events/${TEST_EVENT_ID}/official/end/2026-12-05.pdf`);
      expect(text()).toContain('Oficial · Revisão 1');
      expect(text()).not.toContain('Nenhuma bateria');
    });

    it('sem penalidade de CH, a coluna PENAL. CH não aparece', async () => {
      const dto = enduroDay();
      dto.rows = dto.rows.map((r) => ({ ...r, enduro: { ...r.enduro!, chPenaltyMs: 0 } }));
      const { text } = await openEnduro(ENDURO_EVENT(), dto);
      expect(text()).not.toContain('PENAL. CH');
    });

    it('aviso `day` da categoria em tela busca a classificação de novo; de outra categoria, não', async () => {
      await openEnduro(ENDURO_EVENT());
      const calls = feed.loadDay.mock.calls.length;
      feed.dayChanged.set({ categoryId: 'mx2', day: '2026-12-05' });
      await TestBed.inject(ApplicationRef).whenStable();
      expect(feed.loadDay.mock.calls.length).toBe(calls);
      feed.dayChanged.set({ categoryId: 'end', day: '2026-12-05' });
      await TestBed.inject(ApplicationRef).whenStable();
      expect(feed.loadDay.mock.calls.length).toBe(calls + 1);
    });

    it('motocross sem nenhuma bateria mantém a mensagem de sempre (a modalidade manda)', async () => {
      const { el, text } = await setup(ENDURO_EVENT({ heats: [] }));
      expect(el.querySelector('[data-testid="enduro-official"]')).toBeNull();
      expect(text()).toContain('Nenhuma bateria desta categoria neste dia.');
    });

    it('a categoria de motocross continua mostrando as baterias', async () => {
      const { el } = await setup(ENDURO_EVENT());
      expect(el.querySelector('[data-testid="main-heat"]')).not.toBeNull();
      expect(el.querySelector('[data-testid="enduro-official"]')).toBeNull();
    });
  });
});

describe('Rotas do ao vivo', () => {
  const settle = () => new Promise((resolve) => setTimeout(resolve));

  beforeEach(() => {
    FakeEventSource.instances = [];
    vi.stubGlobal('EventSource', FakeEventSource);
    TestBed.configureTestingModule({
      providers: [
        provideRouter([{ path: 'ao-vivo', children: liveRoutes }], withComponentInputBinding()),
        provideHttpClient(),
        provideHttpClientTesting(),
      ],
    });
  });
  afterEach(() => {
    TestBed.resetTestingModule();
    vi.unstubAllGlobals();
  });

  async function open(url: string, current: string | null) {
    const harness = await RouterTestingHarness.create();
    const navigation = harness.navigateByUrl(url);
    await settle(); // o guard pergunta o evento atual um tique depois
    TestBed.inject(HttpTestingController).expectOne(`${LIVE_API_URL}/current`).flush({ eventId: current });
    await navigation;
    return { url: TestBed.inject(Router).url, root: harness.fixture.nativeElement as HTMLElement };
  }

  it('/ao-vivo leva ao evento atual', async () => {
    const { url, root } = await open('/ao-vivo', TEST_EVENT_ID);
    expect(url).toBe(`/ao-vivo/${TEST_EVENT_ID}`);
    expect(root.querySelector('app-live-event-page')).not.toBeNull();
  });

  it('/ao-vivo/telao leva ao telão do evento atual', async () => {
    const { url } = await open('/ao-vivo/telao', TEST_EVENT_ID);
    expect(url).toBe(`/ao-vivo/${TEST_EVENT_ID}/telao`);
  });

  it(`falha do /current: avisa que não conectou e tenta de novo em ${CURRENT_RETRY_MS / 1000} s`, async () => {
    const harness = await RouterTestingHarness.create();
    const http = TestBed.inject(HttpTestingController);
    const navigation = harness.navigateByUrl('/ao-vivo/telao');
    await settle();
    // Relógio falso antes de a tela de aviso nascer: o timer da nova tentativa é agendado nele.
    vi.useFakeTimers();
    try {
      http.expectOne(`${LIVE_API_URL}/current`).flush(null, { status: 500, statusText: 'Erro' });
      await vi.advanceTimersByTimeAsync(0);
      await navigation;
      harness.fixture.detectChanges();
      const root = harness.fixture.nativeElement as HTMLElement;
      expect(root.textContent).toContain('Não foi possível conectar. Tentando de novo…');
      expect(root.textContent).not.toContain('Nenhuma prova ao vivo agora');

      await vi.advanceTimersByTimeAsync(CURRENT_RETRY_MS - 1);
      http.expectNone(`${LIVE_API_URL}/current`);
      await vi.advanceTimersByTimeAsync(1);
      http.expectOne(`${LIVE_API_URL}/current`).flush({ eventId: TEST_EVENT_ID });
      await vi.advanceTimersByTimeAsync(0);
    } finally {
      vi.useRealTimers();
    }
    await harness.fixture.whenStable();
    expect(TestBed.inject(Router).url).toBe(`/ao-vivo/${TEST_EVENT_ID}/telao`);
  });

  it('sem evento publicado, avisa que não há prova ao vivo', async () => {
    const { url, root } = await open('/ao-vivo', null);
    expect(url).toBe('/ao-vivo');
    expect(root.textContent).toContain('Nenhuma prova ao vivo agora');
  });
});
