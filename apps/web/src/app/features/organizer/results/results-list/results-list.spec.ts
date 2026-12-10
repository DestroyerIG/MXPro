import { HttpTestingController } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { Router, provideRouter } from '@angular/router';
import type { Role } from '@mxpro/shared';
import { provideTestHttp, signInAs } from '../../../../core/auth/session.testing';
import { LIVE_API_URL } from '../../../live/live-api';
import { EVENTS_URL } from '../../events/events-api';
import { eventDto, settle } from '../../events/events.testing';
import { ResultsApi, resultsUrl } from '../results-api';
import { revisionDto, summaryDto } from '../results.testing';
import { ResultsList } from './results-list';

const EVENT = eventDto({ startDate: '2099-03-13', endDate: '2099-03-13' });

const SUMMARIES = [
  summaryDto({ categoryName: 'MX1' }),
  summaryDto({ eventCategoryId: 'ec-ready', categoryName: 'MX2', state: 'READY', heatsFinished: 2, unresolvedCount: 3 }),
  summaryDto({
    eventCategoryId: 'ec-official',
    categoryName: 'Feminino',
    state: 'OFFICIAL',
    heatsFinished: 2,
    current: revisionDto({ revision: 2, id: 'rev-2' }),
    lateEventCount: 4,
  }),
  summaryDto({ eventCategoryId: 'ec-next-day', categoryName: '65cc', day: '2099-03-14' }),
];

describe('ResultsList (/painel/resultados)', () => {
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

  /** `liveEventId`: o evento que o link curto /telao abre (`/api/public/live/current`). */
  async function setup(role: Role = 'ORGANIZER', summaries = SUMMARIES, liveEventId: string | null = EVENT.id) {
    TestBed.configureTestingModule({ providers: [provideRouter([]), provideTestHttp()] });
    http = TestBed.inject(HttpTestingController);
    await signInAs(role);
    const fixture = TestBed.createComponent(ResultsList);
    fixture.detectChanges();
    await settle();
    http.expectOne(EVENTS_URL).flush({ events: [EVENT] });
    http.expectOne(`${LIVE_API_URL}/current`).flush({ eventId: liveEventId });
    await settle();
    TestBed.tick();
    http.expectOne(resultsUrl(EVENT.id)).flush(summaries);
    await settle();
    await fixture.whenStable();
    el = fixture.nativeElement as HTMLElement;
    return fixture;
  }

  const rows = () => [...el.querySelectorAll('tbody tr')];
  const rowOf = (name: string) => rows().find((r) => r.querySelector('td')?.textContent?.includes(name))!;
  const text = (node: Element) => node.textContent?.replace(/\s+/g, ' ').trim() ?? '';
  const control = (row: Element, label: string) =>
    [...row.querySelectorAll<HTMLElement>('a, button')].find((c) => text(c).startsWith(label));

  it('links do ao vivo: telão e página do evento, em endereço completo', async () => {
    await setup();
    const links = el.querySelector('[data-testid="live-links"]')!;
    const href = (text: string) => [...links.querySelectorAll('a')].find((a) => a.textContent?.includes(text))?.getAttribute('href');
    expect(href('Abrir telão')).toBe(`${location.origin}/ao-vivo/${EVENT.id}/telao`);
    expect(href('Abrir página ao vivo')).toBe(`${location.origin}/ao-vivo/${EVENT.id}`);
    expect(links.textContent).not.toContain('depois que o evento for publicado');
  });

  it('Copiar link do telão copia o endereço e confirma na tela', async () => {
    const writeText = vi.fn(async () => undefined);
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    const fixture = await setup();
    const button = [...el.querySelectorAll<HTMLButtonElement>('[data-testid="live-links"] button')].find((b) => b.textContent?.includes('Copiar'))!;
    button.click();
    await fixture.whenStable();
    expect(writeText).toHaveBeenCalledWith(`${location.origin}/ao-vivo/${EVENT.id}/telao`);
    expect(button.textContent).toContain('Link copiado!');
  });

  it('"Telão mostra": fixa uma categoria no link do telão (?categoria=)', async () => {
    const fixture = await setup('ORGANIZER', [
      summaryDto({ categoryId: 'cat-mx1', categoryName: 'MX1' }),
      summaryDto({ eventCategoryId: 'ec-2', categoryId: 'cat-mx2', categoryName: 'MX2' }),
      summaryDto({ eventCategoryId: 'ec-3', categoryId: 'cat-mx2', categoryName: 'MX2', day: '2099-03-14' }),
    ]);
    const select = el.querySelector<HTMLSelectElement>('#board-category')!;
    expect([...select.options].map((o) => o.textContent?.trim())).toEqual(['Todas as categorias (rodízio)', 'Só MX1', 'Só MX2']);
    const board = () => [...el.querySelectorAll('[data-testid="live-links"] a')].find((a) => a.textContent?.includes('Abrir telão'))?.getAttribute('href');
    expect(board()).toBe(`${location.origin}/ao-vivo/${EVENT.id}/telao`);

    select.value = 'cat-mx2';
    select.dispatchEvent(new Event('change'));
    await fixture.whenStable();
    expect(board()).toBe(`${location.origin}/ao-vivo/${EVENT.id}/telao?categoria=cat-mx2`);
    expect(el.textContent).toContain('a TV mostra só ela');
    expect(text(el.querySelector('[data-testid="short-board"]')!)).toContain(`${location.host}/telao/mx2`);
  });

  it('endereço curto para digitar na TV, só no evento que o /telao abre', async () => {
    await setup();
    expect(text(el.querySelector('[data-testid="short-board"]')!)).toContain(`Para digitar na TV: ${location.host}/telao`);
    TestBed.resetTestingModule();
    await setup('ORGANIZER', SUMMARIES, 'outro-evento');
    expect(el.querySelector('[data-testid="short-board"]')).toBeNull();
  });

  it('endereço curto com categoria: não oferece se dois nomes dão o mesmo nome curto', async () => {
    const fixture = await setup('ORGANIZER', [
      summaryDto({ categoryId: 'cat-a', categoryName: 'Força Livre' }),
      summaryDto({ eventCategoryId: 'ec-2', categoryId: 'cat-b', categoryName: 'Forca livre' }),
    ]);
    const select = el.querySelector<HTMLSelectElement>('#board-category')!;
    select.value = 'cat-a';
    select.dispatchEvent(new Event('change'));
    await fixture.whenStable();
    expect(el.querySelector('[data-testid="short-board"]')).toBeNull();
  });

  it('uma categoria só: sem o seletor do telão', async () => {
    await setup();
    expect(el.querySelector('#board-category')).toBeNull();
  });

  it('mostra os três estados com os textos certos e as baterias encerradas', async () => {
    await setup();
    expect(rows()).toHaveLength(3); // só o dia selecionado (13/03)
    expect(text(rowOf('MX1'))).toContain('Aguardando baterias');
    expect(text(rowOf('MX1'))).toContain('1/2 baterias encerradas');
    expect(text(rowOf('MX2'))).toContain('Pronta para oficializar');
    expect(text(rowOf('Feminino'))).toContain('Oficial · Rev. 2');
  });

  it('os selos só aparecem quando há valor', async () => {
    await setup();
    expect(text(rowOf('MX1'))).not.toContain('Não identificadas');
    expect(text(rowOf('MX1'))).not.toContain('Eventos depois da oficialização');
    expect(text(rowOf('MX2'))).toContain('Não identificadas: 3');
    expect(text(rowOf('Feminino'))).toContain('Eventos depois da oficialização: 4');
    expect(text(rowOf('Feminino'))).not.toContain('Não identificadas');
  });

  const ENDURO = summaryDto({ eventCategoryId: 'ec-enduro', categoryName: 'Enduro Pro', modality: 'ENDURO', heatsTotal: 0, heatsFinished: 0, state: 'READY' });

  it('o item de enduro leva à grade de tempos, não à revisão', async () => {
    await setup('ORGANIZER', [ENDURO]);
    const link = control(rowOf('Enduro Pro'), 'Tempos') as HTMLAnchorElement;
    expect(link.getAttribute('href')).toBe(`/painel/resultados/${EVENT.id}/enduro/ec-enduro/2099-03-13`);
    expect(control(rowOf('Enduro Pro'), 'Revisar')).toBeUndefined();
  });

  it('motocross sem bateria continua indo para a revisão (a modalidade manda, não o nº de baterias)', async () => {
    await setup('ORGANIZER', [summaryDto({ heatsTotal: 0, heatsFinished: 0 })]);
    expect(control(rowOf('MX1'), 'Revisar')).toBeDefined();
    expect(control(rowOf('MX1'), 'Tempos')).toBeUndefined();
  });

  it('a secretaria só tem link nos itens de enduro; motocross e ações oficiais ficam sem ação', async () => {
    await setup('SECRETARY', [...SUMMARIES, ENDURO, summaryDto({ eventCategoryId: 'ec-enduro-off', categoryName: 'Enduro Off', modality: 'ENDURO', heatsTotal: 0, state: 'OFFICIAL', current: revisionDto() })]);
    expect(control(rowOf('Enduro Pro'), 'Tempos')).toBeDefined();
    expect(control(rowOf('MX1'), 'Revisar')).toBeUndefined();
    expect(control(rowOf('Feminino'), 'PDF')).toBeUndefined();
    expect(control(rowOf('Feminino'), 'Reabrir')).toBeUndefined();
    expect(control(rowOf('Enduro Off'), 'Tempos')).toBeDefined();
    expect(control(rowOf('Enduro Off'), 'PDF')).toBeUndefined();
    expect(control(rowOf('Enduro Off'), 'Reabrir')).toBeUndefined();
  });

  it('PDF e Planilha só aparecem na categoria oficial', async () => {
    await setup();
    expect(control(rowOf('MX2'), 'PDF')).toBeUndefined();
    expect(control(rowOf('MX1'), 'Planilha')).toBeUndefined();
    expect(control(rowOf('Feminino'), 'PDF')).toBeDefined();
    expect(control(rowOf('Feminino'), 'Planilha')).toBeDefined();
  });

  it('Revisar leva para a revisão da categoria no dia', async () => {
    await setup();
    const router = TestBed.inject(Router);
    const navigate = vi.spyOn(router, 'navigateByUrl').mockResolvedValue(true);
    control(rowOf('MX2'), 'Revisar')!.click();
    expect(navigate).toHaveBeenCalled();
    expect(String(navigate.mock.calls[0]![0])).toContain(`/painel/resultados/${EVENT.id}/ec-ready/2099-03-13`);
  });

  it('PDF baixa a revisão atual em pdf e Planilha em xlsx', async () => {
    const fixture = await setup();
    const download = vi.spyOn(TestBed.inject(ResultsApi), 'downloadOfficial').mockResolvedValue(undefined);
    control(rowOf('Feminino'), 'PDF')!.click();
    await fixture.whenStable();
    control(rowOf('Feminino'), 'Planilha')!.click();
    await fixture.whenStable();
    expect(download).toHaveBeenNthCalledWith(1, EVENT.id, 'rev-2', 'pdf');
    expect(download).toHaveBeenNthCalledWith(2, EVENT.id, 'rev-2', 'xlsx');
  });

  it('download em andamento: PDF e Planilha desabilitados e um segundo clique não baixa de novo', async () => {
    await setup();
    let finish!: () => void;
    const download = vi.spyOn(TestBed.inject(ResultsApi), 'downloadOfficial').mockReturnValue(new Promise<void>((resolve) => (finish = resolve)));
    control(rowOf('Feminino'), 'PDF')!.click();
    control(rowOf('Feminino'), 'Planilha')!.click(); // antes da tela atualizar
    TestBed.tick();
    expect((control(rowOf('Feminino'), 'PDF') as HTMLButtonElement).disabled).toBe(true);
    expect((control(rowOf('Feminino'), 'Planilha') as HTMLButtonElement).disabled).toBe(true);
    expect(download).toHaveBeenCalledTimes(1);
    finish();
    await settle();
    TestBed.tick();
    expect((control(rowOf('Feminino'), 'PDF') as HTMLButtonElement).disabled).toBe(false);
  });

  it('abas trocam o dia', async () => {
    const fixture = await setup();
    const tab = [...el.querySelectorAll<HTMLElement>('[role=tab]')].find((t) => text(t).includes('14/03'))!;
    tab.click();
    await fixture.whenStable();
    expect(rows()).toHaveLength(1);
    expect(text(rows()[0]!)).toContain('65cc');
  });

  it('Reabrir só na categoria oficial: pede motivo de 10 caracteres, envia e recarrega a lista', async () => {
    await setup();
    expect(control(rowOf('MX2'), 'Reabrir')).toBeUndefined();
    control(rowOf('Feminino'), 'Reabrir')!.click();
    await settle();
    TestBed.tick();
    const dialog = el.querySelector<HTMLDialogElement>('dialog[open]')!;
    const reason = dialog.querySelector('textarea')!;
    const confirm = dialog.querySelector<HTMLButtonElement>('button[type=submit]')!;
    reason.value = 'Curto';
    reason.dispatchEvent(new Event('input'));
    await settle();
    TestBed.tick();
    expect(confirm.disabled).toBe(true);
    reason.value = 'Volta do 14 chegou depois';
    reason.dispatchEvent(new Event('input'));
    await settle();
    TestBed.tick();
    confirm.click();
    confirm.click();
    await settle();
    const req = http.expectOne(`${EVENTS_URL}/${EVENT.id}/official-results/rev-2/reopen`);
    expect(req.request.body).toEqual({ reason: 'Volta do 14 chegou depois' });
    req.flush(revisionDto({ id: 'rev-2', revision: 2, reopenedAt: Date.now(), reopenReason: 'Volta do 14 chegou depois' }));
    await settle();
    await settle();
    TestBed.tick();
    http.expectOne(resultsUrl(EVENT.id)).flush(SUMMARIES.map((s) => (s.eventCategoryId === 'ec-official' ? { ...s, state: 'READY' as const, current: null } : s)));
    await settle();
    await settle();
    TestBed.tick();
    expect(text(rowOf('Feminino'))).toContain('Pronta para oficializar');
    expect(el.querySelector('dialog[open]')).toBeNull();
  });
});
