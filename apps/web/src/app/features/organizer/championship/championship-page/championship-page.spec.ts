import { HttpTestingController } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import type { Role } from '@mxpro/shared';
import { provideTestHttp, signInAs } from '../../../../core/auth/session.testing';
import { CHAMPIONSHIPS_URL } from '../../events/events-api';
import { settle } from '../../events/events.testing';
import { ChampionshipApi, championshipUrl, standingsUrl } from '../championship-api';
import { CHAMPIONSHIP_LIST, championshipDto, standingsDto } from '../championship.testing';
import { ChampionshipPage } from './championship-page';

describe('ChampionshipPage (/painel/campeonato)', () => {
  let http: HttpTestingController;
  let el: HTMLElement;

  beforeAll(() => {
    // jsdom não implementa o <dialog> modal.
    HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) {
      this.open = true;
    };
    HTMLDialogElement.prototype.close ??= function (this: HTMLDialogElement) {
      this.open = false;
      this.dispatchEvent(new Event('close'));
    };
  });

  /** Abre a tela já com a lista e o ranking respondidos (`standings` null = não responde o ranking). */
  async function setup(opts: { role?: Role; list?: unknown[]; standings?: ReturnType<typeof standingsDto> | null } = {}) {
    TestBed.configureTestingModule({ providers: [provideRouter([]), provideTestHttp()] });
    http = TestBed.inject(HttpTestingController);
    await signInAs(opts.role ?? 'ORGANIZER');
    const fixture = TestBed.createComponent(ChampionshipPage);
    fixture.detectChanges();
    await settle();
    http.expectOne(CHAMPIONSHIPS_URL).flush({ championships: opts.list ?? CHAMPIONSHIP_LIST });
    await settle();
    TestBed.tick();
    if (opts.standings !== null) {
      http.expectOne(standingsUrl('ch-2027')).flush(opts.standings ?? standingsDto());
      await settle();
    }
    await fixture.whenStable();
    el = fixture.nativeElement as HTMLElement;
    return fixture;
  }

  const text = (node: Element | null | undefined) => node?.textContent?.replace(/\s+/g, ' ').trim() ?? '';
  const rows = () => [...el.querySelectorAll('tbody tr')];
  const button = (label: string) => [...el.querySelectorAll<HTMLButtonElement>('button')].find((b) => text(b) === label);

  it('começa no campeonato de temporada mais recente e mostra regras e atualização', async () => {
    await setup();
    expect(text(el)).toContain('Regras: descarte de 1 etapa · desempate:');
    expect(text(el)).toContain('Atualizado após a Etapa 2 · 03/12/2026 14:30');
  });

  it('a tabela mostra o descartado entre parênteses, "–" na etapa não realizada e o total', async () => {
    await setup();
    const joao = text(rows()[0]);
    expect(joao).toContain('João Silva');
    expect(joao).toContain('(22)');
    expect(joao).toContain('47');
    // Etapa 3 ainda não realizada: "–" na coluna; total 47 por último.
    expect(rows()[0]!.querySelectorAll('td')[6]?.textContent?.trim()).toBe('–');
    expect(rows()[0]!.querySelectorAll('td')[7]?.textContent?.trim()).toBe('47');
    expect(text(el)).toContain('( ) = etapa descartada · – = etapa ainda não realizada');
  });

  it('trocar a aba muda a categoria', async () => {
    const fixture = await setup();
    expect(text(rows()[0])).toContain('João Silva');
    [...el.querySelectorAll<HTMLElement>('[role=tab]')].find((t) => text(t) === 'MX2')!.click();
    await fixture.whenStable();
    expect(rows()).toHaveLength(1);
    expect(text(rows()[0])).toContain('Ana Lima');
  });

  it('SECRETARY vê o ranking mas não vê "Editar regras"', async () => {
    await setup({ role: 'SECRETARY' });
    expect(rows().length).toBeGreaterThan(0);
    expect(button('Editar regras')).toBeUndefined();
  });

  it('ORGANIZER vê "Editar regras"', async () => {
    await setup();
    expect(button('Editar regras')).toBeDefined();
  });

  it('salvar regras faz PATCH com descarte e desempate e recarrega o ranking', async () => {
    const fixture = await setup();
    button('Editar regras')!.click();
    await fixture.whenStable();
    const input = el.querySelector<HTMLInputElement>('dialog input[type=number]')!;
    input.value = '2';
    input.dispatchEvent(new Event('input'));
    const select = el.querySelector<HTMLSelectElement>('dialog select')!;
    select.value = 'LAST_STAGE';
    select.dispatchEvent(new Event('input'));
    select.dispatchEvent(new Event('change'));
    await fixture.whenStable();
    el.querySelector<HTMLFormElement>('dialog form')!.dispatchEvent(new Event('submit'));
    await settle();
    const patch = http.expectOne(championshipUrl('ch-2027'));
    expect(patch.request.method).toBe('PATCH');
    expect(patch.request.body).toEqual({ discardCount: 2, tiebreak: 'LAST_STAGE' });
    patch.flush(championshipDto({ discardCount: 2, tiebreak: 'LAST_STAGE' }));
    await settle();
    TestBed.tick();
    // O ranking e a lista são pedidos de novo.
    http.expectOne(standingsUrl('ch-2027')).flush(standingsDto({ championship: championshipDto({ discardCount: 2, tiebreak: 'LAST_STAGE' }) }));
    http.expectOne(CHAMPIONSHIPS_URL).flush({ championships: CHAMPIONSHIP_LIST });
    await settle();
    await fixture.whenStable();
    expect(text(el)).toContain('descarte de 2 etapas');
  });

  it('erro 422 mostra a mensagem da API dentro do diálogo', async () => {
    const fixture = await setup();
    button('Editar regras')!.click();
    await fixture.whenStable();
    el.querySelector<HTMLFormElement>('dialog form')!.dispatchEvent(new Event('submit'));
    await settle();
    http.expectOne(championshipUrl('ch-2027')).flush(
      { code: 'VALIDATION_ERROR', message: 'Informe de 0 a 20 etapas.' },
      { status: 422, statusText: 'Unprocessable Entity' },
    );
    await settle();
    await fixture.whenStable();
    expect(el.querySelector('dialog [role=alert]')?.textContent).toContain('Informe de 0 a 20 etapas.');
  });

  it('exportar PDF da aba pede a categoria; a planilha baixa tudo', async () => {
    const fixture = await setup();
    const api = TestBed.inject(ChampionshipApi);
    const pdf = vi.spyOn(api, 'downloadPdf').mockResolvedValue(undefined);
    const xlsx = vi.spyOn(api, 'downloadXlsx').mockResolvedValue(undefined);
    button('Exportar PDF')!.click();
    await fixture.whenStable();
    button('PDF de todas as categorias')!.click();
    await fixture.whenStable();
    button('Planilha')!.click();
    await fixture.whenStable();
    expect(pdf).toHaveBeenNthCalledWith(1, 'ch-2027', 'cat-mx1');
    expect(pdf).toHaveBeenNthCalledWith(2, 'ch-2027', undefined);
    expect(xlsx).toHaveBeenCalledWith('ch-2027');
  });

  it('download em andamento: botões desabilitados e o segundo clique é ignorado', async () => {
    await setup();
    const api = TestBed.inject(ChampionshipApi);
    let finish!: () => void;
    const xlsx = vi.spyOn(api, 'downloadXlsx').mockReturnValue(new Promise<void>((resolve) => (finish = resolve)));
    button('Planilha')!.click();
    button('Planilha')!.click(); // antes da tela atualizar
    TestBed.tick();
    expect(button('Planilha')!.disabled).toBe(true);
    expect(button('Exportar PDF')!.disabled).toBe(true);
    expect(xlsx).toHaveBeenCalledTimes(1);
    finish();
    await settle();
    TestBed.tick();
    expect(button('Planilha')!.disabled).toBe(false);
  });

  it('usa o nome do content-disposition ao baixar a planilha (pela API, sem mock)', async () => {
    const fixture = await setup();
    const created = URL.createObjectURL;
    const revoked = URL.revokeObjectURL;
    URL.createObjectURL = vi.fn(() => 'blob:x');
    URL.revokeObjectURL = vi.fn();
    const names: string[] = [];
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      names.push(this.download);
    });
    button('Planilha')!.click();
    await settle();
    http
      .expectOne(`${standingsUrl('ch-2027')}.xlsx`)
      .flush(new Blob(['x']), { headers: { 'content-disposition': 'attachment; filename="campeonato-copa-2027-etapa-2.xlsx"' } });
    await settle();
    await fixture.whenStable();
    expect(names).toEqual(['campeonato-copa-2027-etapa-2.xlsx']);
    URL.createObjectURL = created;
    URL.revokeObjectURL = revoked;
    vi.restoreAllMocks();
  });

  it('sem nenhuma etapa oficializada mostra o estado vazio e não oferece exportar', async () => {
    await setup({ standings: standingsDto({ updatedAfterStage: null, categories: [] }) });
    expect(text(el)).toContain('Nenhuma etapa oficializada ainda neste campeonato.');
    expect(button('Planilha')).toBeUndefined();
  });

  it('sem campeonato cadastrado mostra o link para Eventos', async () => {
    await setup({ list: [], standings: null });
    const link = el.querySelector<HTMLAnchorElement>('a[href="/painel/eventos"]');
    expect(link).not.toBeNull();
    expect(text(el)).toContain('Nenhum campeonato cadastrado');
  });
});
