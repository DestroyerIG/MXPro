import { provideHttpClient } from '@angular/common/http';
import { provideHttpClientTesting } from '@angular/common/http/testing';
import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import type { LiveDayDto, LiveEventDto, LiveHeatDto, LiveHeatSummaryDto, LiveRowDto, LiveSponsorDto } from '@mxpro/shared';
import { ENDURO_REFRESH_MS, HEAT_RETRY_MS, LiveFeed } from '../live-feed.service';
import { TEST_EVENT_ID, enduroDay, liveEvent, liveHeat, liveRow } from '../live.testing';
import {
  CATEGORY_ROTATION_MS,
  LiveBoard,
  PAGE_ROTATION_MS,
  ROWS_PER_PAGE,
  SPONSOR_ROTATION_MS,
  SPONSORS_PER_PAGE,
} from './live-board';

/** 12 pilotos, líder com 7 voltas de 10 (como no PDF). */
const ROWS = Array.from({ length: 12 }, (_, i) => liveRow(String(i + 1).padStart(2, '0'), i + 1));

function summary(id: string, overrides: Partial<LiveHeatSummaryDto> = {}): LiveHeatSummaryDto {
  return {
    id,
    name: `Bateria ${id.slice(1)}`,
    status: 'IN_PROGRESS',
    scheduledAt: null,
    startedAt: 1,
    day: '2026-12-05',
    categoryIds: ['mx2'],
    version: 1,
    ...overrides,
  };
}

/** Bateria com nome próprio (o `liveHeat` sempre se chama "Bateria 1"). */
function heat(id: string, version: number, opts: Parameters<typeof liveHeat>[2] = {}): LiveHeatDto {
  const dto = liveHeat(id, version, opts);
  return { ...dto, heat: { ...dto.heat, name: `Bateria ${id.slice(1)}` } };
}

/** Bateria com duas categorias: MX1 (4 voltas) e MX2. */
function twoCategoryHeat(id: string, version: number, mx1Rows: LiveRowDto[], mx2Rows: LiveRowDto[]): LiveHeatDto {
  const dto = heat(id, version, { rows: mx2Rows });
  return {
    ...dto,
    categories: [
      { categoryId: 'mx1', categoryName: 'MX1', leaderLaps: 4, totalLaps: 10, rows: mx1Rows, unavailable: false, official: null },
      ...dto.categories,
    ],
  };
}

function sponsors(n: number): LiveSponsorDto[] {
  return Array.from({ length: n }, (_, i) => ({ name: `Patrocinador ${i + 1}`, logoUrl: `https://logos.test/${i + 1}.png` }));
}

/** LiveFeed de mentira: o telão só lê signals e chama métodos, então o teste controla tudo por aqui. */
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
  readonly loadDay = vi.fn(async (_categoryId: string, _day?: string): Promise<LiveDayDto> => enduroDay());

  setHeats(...dtos: LiveHeatDto[]): void {
    this.heats.set(new Map(dtos.map((d) => [d.heat.id, d])));
  }
}

describe('LiveBoard (telão)', () => {
  let feed: FakeFeed;

  function setup(
    event: LiveEventDto = liveEvent('h1', { heats: [summary('h1')] }),
    heats: LiveHeatDto[] = [liveHeat('h1', 1, { leaderLaps: 7, rows: ROWS })],
    bateria?: string,
    categoria?: string,
  ) {
    return setupWith(() => undefined, event, heats, bateria, categoria);
  }

  /** Como `setup`, mas deixa o teste preparar o feed (ex.: um GET que falha) antes de o telão nascer. */
  async function setupWith(
    prepare: (f: FakeFeed) => void,
    event: LiveEventDto = liveEvent('h1', { heats: [summary('h1')] }),
    heats: LiveHeatDto[] = [liveHeat('h1', 1, { leaderLaps: 7, rows: ROWS })],
    bateria?: string,
    categoria?: string,
  ) {
    feed = new FakeFeed();
    prepare(feed);
    TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting()] });
    TestBed.overrideComponent(LiveBoard, { set: { providers: [{ provide: LiveFeed, useValue: feed }] } });
    const fixture = TestBed.createComponent(LiveBoard);
    fixture.componentRef.setInput('eventId', TEST_EVENT_ID);
    if (bateria) fixture.componentRef.setInput('bateria', bateria);
    if (categoria) fixture.componentRef.setInput('categoria', categoria);
    feed.event.set(event);
    feed.onAirHeatId.set(event.onAirHeatId);
    feed.setHeats(...heats);
    fixture.detectChanges();
    const el = fixture.nativeElement as HTMLElement;
    const title = () => el.querySelector('h1')?.textContent?.replace(/\s+/g, ' ').trim();
    const lap = () => el.querySelector('header p')?.textContent?.trim();
    const rows = () =>
      Array.from(el.querySelectorAll('tbody tr')).map((tr) =>
        Array.from(tr.querySelectorAll('td')).map((td) => td.textContent?.trim()),
      );
    const sponsorFooter = () => el.querySelector('footer[aria-label="Patrocinadores"]');
    const stable = () => fixture.detectChanges();
    /** Avança o relógio falso e redesenha. */
    const tick = async (ms: number) => {
      await vi.advanceTimersByTimeAsync(ms);
      stable();
    };
    return { fixture, el, title, lap, rows, sponsorFooter, stable, tick };
  }

  beforeEach(() => vi.useFakeTimers());
  afterEach(() => {
    TestBed.resetTestingModule();
    vi.useRealTimers();
  });

  it('conecta o feed ao evento da rota (sem perguntar o evento atual)', async () => {
    await setup();
    expect(feed.connect).toHaveBeenCalledWith(TEST_EVENT_ID);
  });

  it('cabeçalho como no PDF: AO VIVO • MX2 - Bateria 1 e Volta 7/10', async () => {
    const { title, lap } = await setup();
    expect(title()).toBe('AO VIVO • MX2 - Bateria 1');
    expect(lap()).toBe('Volta 7/10');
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

  it('desclassificado aparece como DSQ na coluna POS', async () => {
    const dsq: LiveRowDto = { ...liveRow('99', null), status: 'DSQ' };
    const { rows } = await setup(undefined, [liveHeat('h1', 1, { rows: [liveRow('27', 1), dsq] })]);
    expect(rows()[1][0]).toBe('DSQ');
  });

  it(`mostra no máximo ${ROWS_PER_PAGE} linhas e roda as páginas sozinho`, async () => {
    const { el, rows, tick } = await setup();
    expect(rows()).toHaveLength(ROWS_PER_PAGE);
    expect(el.textContent).toContain('1/2');

    await tick(PAGE_ROTATION_MS);
    expect(rows()[0][0]).toBe('11');
    expect(el.textContent).toContain('2/2');
  });

  it('segue a bateria no ar: quando o on-air muda, troca sozinho', async () => {
    const event = liveEvent('h1', { heats: [summary('h1'), summary('h2')] });
    const { title, rows, stable } = await setup(event, [
      heat('h1', 1, { rows: [liveRow('27', 1)] }),
      heat('h2', 1, { rows: [liveRow('51', 1)] }),
    ]);
    expect(title()).toBe('AO VIVO • MX2 - Bateria 1');

    feed.onAirHeatId.set('h2');
    stable();
    expect(title()).toBe('AO VIVO • MX2 - Bateria 2');
    expect(rows()[0][1]).toBe('51');
  });

  it('?bateria fixa a bateria e ignora o on-air', async () => {
    const event = liveEvent('h1', { heats: [summary('h1'), summary('h2', { status: 'FINISHED' })] });
    const { title, rows, stable } = await setup(
      event,
      [heat('h1', 1, { rows: [liveRow('27', 1)] }), heat('h2', 1, { rows: [liveRow('51', 1)], finished: true })],
      'h2',
    );
    expect(title()).toBe('AO VIVO • MX2 - Bateria 2');
    expect(rows()[0][1]).toBe('51');

    feed.onAirHeatId.set('h1');
    stable();
    expect(title()).toBe('AO VIVO • MX2 - Bateria 2');
  });

  it('?bateria de uma bateria que o stream não mandou: busca por GET', async () => {
    const event = liveEvent('h1', { heats: [summary('h1'), summary('h2', { status: 'FINISHED' })] });
    await setup(event, [heat('h1', 1)], 'h2');
    expect(feed.loadHeat).toHaveBeenCalledWith('h2');
    expect(feed.loadHeat).toHaveBeenCalledTimes(1);
  });

  it(`?bateria cujo GET falhou: tenta de novo depois de ${HEAT_RETRY_MS / 1000} s e mostra a bateria`, async () => {
    const event = liveEvent('h1', { heats: [summary('h1'), summary('h2', { status: 'FINISHED' })] });
    const { title, rows, tick } = await setupWith((f) => f.loadHeat.mockRejectedValueOnce(new Error('offline')), event, [heat('h1', 1)], 'h2');
    await tick(0);
    expect(feed.loadHeat).toHaveBeenCalledTimes(1);
    expect(rows()).toHaveLength(0);

    await tick(HEAT_RETRY_MS - 1);
    expect(feed.loadHeat).toHaveBeenCalledTimes(1);
    await tick(1);
    expect(feed.loadHeat).toHaveBeenCalledTimes(2);
    expect(feed.loadHeat).toHaveBeenLastCalledWith('h2');

    feed.setHeats(heat('h1', 1), heat('h2', 1, { rows: [liveRow('51', 1)], finished: true }));
    await tick(0);
    expect(title()).toBe('AO VIVO • MX2 - Bateria 2');
    expect(rows()[0][1]).toBe('51');
  });

  it('?bateria que não existe no evento: segue o on-air', async () => {
    const { title } = await setup(undefined, undefined, 'nao-existe');
    expect(title()).toBe('AO VIVO • MX2 - Bateria 1');
  });

  it(`bateria com duas categorias: alterna a cada ${CATEGORY_ROTATION_MS / 1000} s`, async () => {
    const { title, lap, rows, tick } = await setup(undefined, [
      twoCategoryHeat('h1', 1, [liveRow('11', 1)], [liveRow('27', 1)]),
    ]);
    expect(title()).toBe('AO VIVO • MX1 - Bateria 1');
    expect(lap()).toBe('Volta 4/10');
    expect(rows()[0][1]).toBe('11');

    await tick(CATEGORY_ROTATION_MS - 1);
    expect(title()).toBe('AO VIVO • MX1 - Bateria 1');

    await tick(1);
    expect(title()).toBe('AO VIVO • MX2 - Bateria 1');
    expect(rows()[0][1]).toBe('27');

    await tick(CATEGORY_ROTATION_MS);
    expect(title()).toBe('AO VIVO • MX1 - Bateria 1');
  });

  it(`depois de trocar de categoria, a página 1 fica os ${PAGE_ROTATION_MS / 1000} s inteiros`, async () => {
    const { title, el, tick } = await setup(undefined, [twoCategoryHeat('h1', 1, ROWS, ROWS)]);
    const page = () => el.textContent?.match(/(\d)\/2/)?.[0];
    // 2 páginas: MX1 fica 20 s (1/2 e 2/2), aí entra a MX2 na página 1.
    await tick(PAGE_ROTATION_MS);
    expect([title(), page()]).toEqual(['AO VIVO • MX1 - Bateria 1', '2/2']);
    await tick(PAGE_ROTATION_MS);
    expect([title(), page()]).toEqual(['AO VIVO • MX2 - Bateria 1', '1/2']);
    await tick(PAGE_ROTATION_MS - 1);
    expect([title(), page()]).toEqual(['AO VIVO • MX2 - Bateria 1', '1/2']);
    await tick(1);
    expect([title(), page()]).toEqual(['AO VIVO • MX2 - Bateria 1', '2/2']);
  });

  it('categoria com 25 pilotos mostra as páginas 1, 2 e 3 antes da próxima categoria', async () => {
    const many = Array.from({ length: 25 }, (_, i) => liveRow(String(i + 1).padStart(2, '0'), i + 1));
    const { title, el, tick } = await setup(undefined, [twoCategoryHeat('h1', 1, many, [liveRow('27', 1)])]);
    const page = () => el.textContent?.match(/(\d)\/3/)?.[0] ?? null;
    const seen: (string | null | undefined)[][] = [[title(), page()]];
    for (let i = 0; i < 3; i++) {
      await tick(PAGE_ROTATION_MS);
      seen.push([title(), page()]);
    }
    expect(seen).toEqual([
      ['AO VIVO • MX1 - Bateria 1', '1/3'],
      ['AO VIVO • MX1 - Bateria 1', '2/3'],
      ['AO VIVO • MX1 - Bateria 1', '3/3'],
      ['AO VIVO • MX2 - Bateria 1', null],
    ]);
  });

  describe('?categoria fixa uma categoria (uma TV por categoria)', () => {
    const CATS = [
      { id: 'mx1', name: 'MX1', modality: 'MOTOCROSS' as const },
      { id: 'mx2', name: 'MX2', modality: 'MOTOCROSS' as const },
    ];

    it('bateria com duas categorias: mostra só a fixada, sem rodízio', async () => {
      const event = liveEvent('h1', { categories: CATS, heats: [summary('h1', { categoryIds: ['mx1', 'mx2'] })] });
      const { title, rows, tick } = await setup(event, [twoCategoryHeat('h1', 1, [liveRow('11', 1)], [liveRow('27', 1)])], undefined, 'mx2');
      expect(title()).toBe('AO VIVO • MX2 - Bateria 1');
      expect(rows()[0][1]).toBe('27');
      await tick(5 * CATEGORY_ROTATION_MS);
      expect(title()).toBe('AO VIVO • MX2 - Bateria 1');
      expect(rows()).toHaveLength(1);
    });

    it('aceita o nome curto da categoria (link /telao/forca-livre), sem acento nem maiúsculas', async () => {
      const categories = [
        { id: 'mx1', name: 'Master 35+', modality: 'MOTOCROSS' as const },
        { id: 'mx2', name: 'Força Livre', modality: 'MOTOCROSS' as const },
      ];
      const event = liveEvent('h1', { categories, heats: [summary('h1', { categoryIds: ['mx1', 'mx2'] })] });
      const { rows, tick } = await setup(event, [twoCategoryHeat('h1', 1, [liveRow('11', 1)], [liveRow('27', 1)])], undefined, 'Forca-Livre');
      expect(rows()[0][1]).toBe('27');
      await tick(5 * CATEGORY_ROTATION_MS);
      expect(rows()).toHaveLength(1);
      expect(rows()[0][1]).toBe('27');
    });

    it('outra categoria no ar: fica na última bateria encerrada da fixada e troca quando a dela largar', async () => {
      const event = liveEvent('h2', {
        categories: CATS,
        heats: [
          summary('h1', { status: 'FINISHED', startedAt: 1, categoryIds: ['mx2'] }),
          summary('h3', { status: 'FINISHED', startedAt: 3, categoryIds: ['mx2'] }),
          summary('h2', { startedAt: 5, categoryIds: ['mx1'] }),
        ],
      });
      const { title, rows, fixture } = await setup(
        event,
        [
          heat('h1', 1, { rows: [liveRow('51', 1)], finished: true }),
          heat('h3', 1, { rows: [liveRow('27', 1)], finished: true }),
          heat('h2', 1, { rows: [liveRow('11', 1)] }),
        ],
        undefined,
        'mx2',
      );
      expect(title()).toBe('AO VIVO • MX2 - Bateria 3');
      expect(rows()[0][1]).toBe('27');

      feed.event.set({ ...event, heats: [...event.heats, summary('h4', { categoryIds: ['mx2'] })], onAirHeatId: 'h4' });
      feed.onAirHeatId.set('h4');
      feed.setHeats(...feed.heats().values(), heat('h4', 1, { rows: [liveRow('33', 1)] }));
      fixture.detectChanges();
      expect(title()).toBe('AO VIVO • MX2 - Bateria 4');
      expect(rows()[0][1]).toBe('33');
    });

    it('nenhuma bateria da categoria correu ainda: "Aguarde a próxima bateria da MX2"', async () => {
      const event = liveEvent('h2', { categories: CATS, heats: [summary('h2', { categoryIds: ['mx1'] })] });
      const { el, rows } = await setup(event, [heat('h2', 1, { rows: [liveRow('11', 1)] })], undefined, 'mx2');
      expect(el.textContent).toContain('Aguarde a próxima bateria da MX2');
      expect(rows()).toEqual([]);
    });

    it('categoria que não existe no evento: telão normal', async () => {
      const { title } = await setup(undefined, undefined, undefined, 'nao-existe');
      expect(title()).toBe('AO VIVO • MX2 - Bateria 1');
    });
  });

  it('depois da bandeirada mostra BANDEIRADA, até outra bateria entrar no ar', async () => {
    const event = liveEvent('h1', { heats: [summary('h1'), summary('h2', { status: 'SCHEDULED', startedAt: null })] });
    const { lap, stable } = await setup(event, [liveHeat('h1', 1, { leaderLaps: 7 })]);
    expect(lap()).toBe('Volta 7/10');

    feed.setHeats(liveHeat('h1', 2, { leaderLaps: 10, finished: true }));
    stable();
    expect(lap()).toBe('BANDEIRADA');

    feed.setHeats(liveHeat('h1', 2, { leaderLaps: 10, finished: true }), heat('h2', 1, { leaderLaps: 0 }));
    feed.onAirHeatId.set('h2');
    stable();
    expect(lap()).toBe('Volta 0/10');
  });

  it('não pisca "subiu" ao trocar de bateria (compara só dentro da mesma bateria e categoria)', async () => {
    const event = liveEvent('h1', { heats: [summary('h1'), summary('h2')] });
    const { el, stable } = await setup(event, [
      heat('h1', 1, { rows: [liveRow('01', 1), liveRow('02', 2)] }),
      heat('h2', 1, { rows: [liveRow('02', 1), liveRow('01', 2)] }),
    ]);
    expect(el.querySelectorAll('.live-moved-up')).toHaveLength(0);

    feed.onAirHeatId.set('h2');
    stable();
    expect(el.querySelectorAll('.live-moved-up')).toHaveLength(0);
  });

  it('na mesma bateria, marca quem subiu de posição', async () => {
    const { el, stable } = await setup(undefined, [liveHeat('h1', 1, { rows: [liveRow('01', 1), liveRow('02', 2)] })]);
    feed.setHeats(liveHeat('h1', 2, { rows: [liveRow('02', 1), liveRow('01', 2)] }));
    stable();
    const moved = Array.from(el.querySelectorAll('tbody tr.live-moved-up')).map((tr) => tr.querySelector('td + td')?.textContent?.trim());
    expect(moved).toEqual(['02']);
  });

  it(`patrocinadores em rodízio, de ${SPONSORS_PER_PAGE} em ${SPONSORS_PER_PAGE} a cada ${SPONSOR_ROTATION_MS / 1000} s`, async () => {
    const event = liveEvent('h1', { heats: [summary('h1')], sponsors: sponsors(6) });
    const { sponsorFooter, tick } = await setup(event);
    const alts = () => Array.from(sponsorFooter()?.querySelectorAll('img') ?? []).map((img) => img.alt);
    expect(alts()).toEqual(['Patrocinador 1', 'Patrocinador 2', 'Patrocinador 3', 'Patrocinador 4']);

    await tick(SPONSOR_ROTATION_MS);
    expect(alts()).toEqual(['Patrocinador 5', 'Patrocinador 6']);

    await tick(SPONSOR_ROTATION_MS);
    expect(alts()).toEqual(['Patrocinador 1', 'Patrocinador 2', 'Patrocinador 3', 'Patrocinador 4']);
  });

  it('sem patrocinadores, o rodapé de patrocinadores some', async () => {
    const { el, sponsorFooter } = await setup();
    expect(sponsorFooter()).toBeNull();
    expect(el.textContent).not.toContain('Patrocinadores');
  });

  it('logo que não carrega mostra o nome do patrocinador', async () => {
    const event = liveEvent('h1', { heats: [summary('h1')], sponsors: sponsors(2) });
    const { sponsorFooter, stable } = await setup(event);
    sponsorFooter()!.querySelector('img')!.dispatchEvent(new Event('error'));
    stable();
    expect(sponsorFooter()!.querySelectorAll('img')).toHaveLength(1);
    expect(sponsorFooter()!.textContent).toContain('Patrocinador 1');
  });

  it('enquanto o GET do evento não volta: "Carregando…", não "Aguarde a próxima bateria"; depois, sem bateria no ar, "Aguarde…"', async () => {
    feed = new FakeFeed();
    TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting()] });
    TestBed.overrideComponent(LiveBoard, { set: { providers: [{ provide: LiveFeed, useValue: feed }] } });
    const fixture = TestBed.createComponent(LiveBoard);
    fixture.componentRef.setInput('eventId', TEST_EVENT_ID);
    fixture.detectChanges();
    const main = () => (fixture.nativeElement as HTMLElement).querySelector('main')?.textContent?.replace(/\s+/g, ' ').trim();
    expect(main()).toBe('Carregando…');

    // O evento chegou, sem bateria no ar.
    feed.event.set(liveEvent(null));
    fixture.detectChanges();
    expect(main()).toBe('Aguarde a próxima bateria');
  });

  it('com `?bateria` fixada, enquanto nem o evento nem a bateria chegaram: "Carregando…"', async () => {
    feed = new FakeFeed();
    TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting()] });
    TestBed.overrideComponent(LiveBoard, { set: { providers: [{ provide: LiveFeed, useValue: feed }] } });
    const fixture = TestBed.createComponent(LiveBoard);
    fixture.componentRef.setInput('eventId', TEST_EVENT_ID);
    fixture.componentRef.setInput('bateria', 'h1');
    fixture.detectChanges();
    const main = () => (fixture.nativeElement as HTMLElement).querySelector('main')?.textContent?.replace(/\s+/g, ' ').trim();
    expect(main()).toBe('Carregando…');
    await fixture.whenStable();
  });

  it('sem bateria no ar: "Aguarde a próxima bateria"', async () => {
    const { el, title } = await setup(liveEvent(null), []);
    expect(title()).toBe('AO VIVO');
    expect(el.textContent).toContain('Aguarde a próxima bateria');
  });

  it('sem conexão, mantém a classificação e avisa que está desatualizada', async () => {
    const { el, rows, stable } = await setup();
    feed.stale.set(true);
    stable();
    expect(el.querySelector('[role="status"]')?.textContent).toContain('Sem conexão');
    expect(rows().length).toBeGreaterThan(0);
  });

  it('nada de dados pessoais além de nº, nome e equipe', async () => {
    const { el } = await setup();
    expect(el.textContent).not.toMatch(/@|CPF|\(\d{2}\)/);
  });
});

describe('LiveBoard (telão) com Enduro', () => {
  let feed: FakeFeed;
  const ENDURO = { id: 'end', name: 'Enduro Pro', modality: 'ENDURO' as const };
  const ENDURO_2 = { id: 'end2', name: 'Enduro Master', modality: 'ENDURO' as const };

  async function setup(event: LiveEventDto, heats: LiveHeatDto[] = [], days: Record<string, LiveDayDto> = {}, bateria?: string, categoria?: string) {
    feed = new FakeFeed();
    feed.loadDay.mockImplementation(async (categoryId: string) => days[categoryId] ?? enduroDay({ categoryId }));
    TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting()] });
    TestBed.overrideComponent(LiveBoard, { set: { providers: [{ provide: LiveFeed, useValue: feed }] } });
    const fixture = TestBed.createComponent(LiveBoard);
    fixture.componentRef.setInput('eventId', TEST_EVENT_ID);
    if (bateria) fixture.componentRef.setInput('bateria', bateria);
    if (categoria) fixture.componentRef.setInput('categoria', categoria);
    feed.event.set(event);
    feed.onAirHeatId.set(event.onAirHeatId);
    feed.setHeats(...heats);
    fixture.detectChanges();
    await vi.advanceTimersByTimeAsync(0);
    fixture.detectChanges();
    const el = fixture.nativeElement as HTMLElement;
    const title = () => el.querySelector('h1')?.textContent?.replace(/\s+/g, ' ').trim();
    const status = () => el.querySelector('header p')?.textContent?.trim();
    const rows = () =>
      Array.from(el.querySelectorAll('tbody tr')).map((tr) => Array.from(tr.querySelectorAll('td')).map((td) => td.textContent?.trim()));
    const tick = async (ms: number) => {
      await vi.advanceTimersByTimeAsync(ms);
      fixture.detectChanges();
    };
    return { el, title, status, rows, tick, fixture };
  }

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-05T15:00:00Z'));
  });
  afterEach(() => {
    TestBed.resetTestingModule();
    vi.useRealTimers();
  });

  it('evento só de Enduro: classificação provisória do dia, com especiais, penalidade, total e diferença', async () => {
    const { el, title, status, rows } = await setup(liveEvent(null, { categories: [ENDURO] }));
    expect(feed.loadDay).toHaveBeenCalledWith('end', '2026-12-05');
    expect(title()).toBe('AO VIVO • Enduro Pro - Enduro');
    expect(status()).toBe('PROVISÓRIO');
    expect(Array.from(el.querySelectorAll('thead th')).map((th) => th.textContent?.trim())).toEqual([
      'POS', 'Nº', 'PILOTO', 'ES1', 'ES2', 'PENAL. CH', 'TOTAL', 'DIF.',
    ]);
    expect(rows()).toEqual([
      ['1', '7', 'Ana Souza', '1:00.000', '1:01.500', '-', '2:01.500', '-'],
      ['2', '9', 'Bia Lima', '1:02.000', '1:04.000', '+30 s', '2:36.000', '+34.5'],
      ['NC', '11', 'Caio Reis', '1:03.000', '-', '-', '-', '-'],
    ]);
    expect(el.textContent).not.toContain('Aguarde a próxima bateria');
  });

  it('oficializada: o cabeçalho diz OFICIAL', async () => {
    const { status } = await setup(liveEvent(null, { categories: [ENDURO] }), [], {
      end: enduroDay({ provisional: false, official: { revision: 1, officializedAt: 1 } }),
    });
    expect(status()).toBe('OFICIAL');
  });

  it('ninguém com tempo ainda: "Aguardando os tempos"', async () => {
    const empty = enduroDay();
    empty.rows = empty.rows.map((r) => ({ ...r, position: null, enduro: { ...r.enduro!, specials: [null, null], totalMs: null, status: 'INCOMPLETE' } }));
    const { el, rows } = await setup(liveEvent(null, { categories: [ENDURO] }), [], { end: empty });
    expect(el.textContent).toContain('Aguardando os tempos');
    expect(rows()).toEqual([]);
  });

  it('duas categorias de Enduro: rodízio entre elas', async () => {
    const { title, tick } = await setup(liveEvent(null, { categories: [ENDURO, ENDURO_2] }), [], { end2: enduroDay({ categoryId: 'end2' }) });
    expect(title()).toBe('AO VIVO • Enduro Pro - Enduro');
    await tick(CATEGORY_ROTATION_MS);
    expect(title()).toBe('AO VIVO • Enduro Master - Enduro');
  });

  it('aviso `day` busca de novo na hora; e a cada 30 s mesmo sem aviso', async () => {
    const { tick } = await setup(liveEvent(null, { categories: [ENDURO] }));
    const calls = feed.loadDay.mock.calls.length;
    feed.dayChanged.set({ categoryId: 'end', day: '2026-12-05' });
    await tick(0);
    expect(feed.loadDay.mock.calls.length).toBe(calls + 1);
    await tick(ENDURO_REFRESH_MS);
    expect(feed.loadDay.mock.calls.length).toBe(calls + 2);
  });

  it('bateria de motocross em prova tem prioridade sobre o Enduro', async () => {
    const event = liveEvent('h1', { categories: [{ id: 'mx2', name: 'MX2', modality: 'MOTOCROSS' }, ENDURO], heats: [summary('h1')] });
    const { title } = await setup(event, [liveHeat('h1', 1, { leaderLaps: 7, rows: ROWS })]);
    expect(title()).toBe('AO VIVO • MX2 - Bateria 1');
    expect(feed.loadDay).not.toHaveBeenCalled();
  });

  describe('evento misto, entre baterias (última encerrada no ar)', () => {
    const MIXED = (boardAlternatesEnduro: boolean) =>
      liveEvent('h1', {
        categories: [{ id: 'mx2', name: 'MX2', modality: 'MOTOCROSS' }, ENDURO],
        heats: [summary('h1', { status: 'FINISHED' })],
        boardAlternatesEnduro,
      });
    // 12 pilotos = 2 páginas: a bateria fica 20 s (2 × 10 s) antes de passar a vez.
    const FINISHED = [liveHeat('h1', 1, { leaderLaps: 7, rows: ROWS, finished: true })];

    it('opção desligada (padrão): fica na última bateria encerrada, sem buscar o Enduro', async () => {
      const { title, tick } = await setup(MIXED(false), FINISHED);
      expect(title()).toBe('AO VIVO • MX2 - Bateria 1');
      await tick(60_000);
      expect(title()).toBe('AO VIVO • MX2 - Bateria 1');
      expect(feed.loadDay).not.toHaveBeenCalled();
    });

    it('opção ligada: alterna a bateria encerrada e o Enduro', async () => {
      const { title, tick } = await setup(MIXED(true), FINISHED);
      expect(title()).toBe('AO VIVO • MX2 - Bateria 1');
      expect(feed.loadDay).toHaveBeenCalledWith('end', '2026-12-05');
      await tick(2 * PAGE_ROTATION_MS);
      expect(title()).toBe('AO VIVO • Enduro Pro - Enduro');
      await tick(CATEGORY_ROTATION_MS);
      expect(title()).toBe('AO VIVO • MX2 - Bateria 1');
    });

    it('opção ligada, mas uma bateria larga: só a bateria em prova', async () => {
      const event = MIXED(true);
      const { title, tick, fixture } = await setup(event, FINISHED);
      feed.event.set({ ...event, heats: [summary('h1', { status: 'FINISHED' }), summary('h2')], onAirHeatId: 'h2' });
      feed.onAirHeatId.set('h2');
      feed.setHeats(...FINISHED, liveHeat('h2', 1, { leaderLaps: 2, rows: ROWS }));
      fixture.detectChanges();
      await tick(60_000);
      expect(title()).toBe('AO VIVO • MX2 - Bateria 1');
      expect(feed.heats().get('h2')?.heat.status).toBe('IN_PROGRESS');
    });
  });

  it('`?categoria` de Enduro: só aquela categoria, mesmo com bateria de motocross em prova', async () => {
    const event = liveEvent('h1', { categories: [{ id: 'mx2', name: 'MX2', modality: 'MOTOCROSS' }, ENDURO, ENDURO_2], heats: [summary('h1')] });
    const { title, tick } = await setup(event, [liveHeat('h1', 1, { leaderLaps: 7, rows: ROWS })], { end2: enduroDay({ categoryId: 'end2' }) }, undefined, 'end2');
    expect(title()).toBe('AO VIVO • Enduro Master - Enduro');
    expect(feed.loadDay).toHaveBeenCalledWith('end2', '2026-12-05');
    expect(feed.loadDay).not.toHaveBeenCalledWith('end', expect.anything());
    await tick(5 * CATEGORY_ROTATION_MS);
    expect(title()).toBe('AO VIVO • Enduro Master - Enduro');
  });

  it('`?categoria` de motocross num evento com Enduro: não entra no rodízio do Enduro', async () => {
    const event = liveEvent(null, { categories: [{ id: 'mx2', name: 'MX2', modality: 'MOTOCROSS' }, ENDURO], heats: [summary('h1', { status: 'FINISHED' })] });
    const { title, tick } = await setup(event, [liveHeat('h1', 1, { leaderLaps: 7, rows: ROWS, finished: true })], {}, undefined, 'mx2');
    expect(title()).toBe('AO VIVO • MX2 - Bateria 1');
    await tick(60_000);
    expect(title()).toBe('AO VIVO • MX2 - Bateria 1');
    expect(feed.loadDay).not.toHaveBeenCalled();
  });

  it('`?bateria` fixa a bateria mesmo com Enduro no evento', async () => {
    const event = liveEvent(null, { categories: [{ id: 'mx2', name: 'MX2', modality: 'MOTOCROSS' }, ENDURO], heats: [summary('h1', { status: 'FINISHED' })] });
    const { title } = await setup(event, [liveHeat('h1', 1, { leaderLaps: 7, rows: ROWS })], {}, 'h1');
    expect(title()).toBe('AO VIVO • MX2 - Bateria 1');
  });
});
