import { provideHttpClient } from '@angular/common/http';
import { provideHttpClientTesting } from '@angular/common/http/testing';
import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import type { LiveEventDto, LiveHeatDto, LiveHeatSummaryDto, LiveRowDto, LiveSponsorDto } from '@mxpro/shared';
import { LiveFeed } from '../live-feed.service';
import { TEST_EVENT_ID, liveEvent, liveHeat, liveRow } from '../live.testing';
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
      { categoryId: 'mx1', categoryName: 'MX1', leaderLaps: 4, totalLaps: 10, rows: mx1Rows, unavailable: false },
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
  readonly connect = vi.fn();
  readonly loadHeat = vi.fn();

  setHeats(...dtos: LiveHeatDto[]): void {
    this.heats.set(new Map(dtos.map((d) => [d.heat.id, d])));
  }
}

describe('LiveBoard (telão)', () => {
  let feed: FakeFeed;

  async function setup(
    event: LiveEventDto = liveEvent('h1', { heats: [summary('h1')] }),
    heats: LiveHeatDto[] = [liveHeat('h1', 1, { leaderLaps: 7, rows: ROWS })],
    bateria?: string,
  ) {
    feed = new FakeFeed();
    TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting()] });
    TestBed.overrideComponent(LiveBoard, { set: { providers: [{ provide: LiveFeed, useValue: feed }] } });
    const fixture = TestBed.createComponent(LiveBoard);
    fixture.componentRef.setInput('eventId', TEST_EVENT_ID);
    if (bateria) fixture.componentRef.setInput('bateria', bateria);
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
