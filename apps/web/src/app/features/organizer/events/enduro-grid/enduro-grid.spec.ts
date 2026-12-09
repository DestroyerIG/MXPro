import { HttpTestingController } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import type { EnduroStartGridDto, EnduroStartPositionDto } from '@mxpro/shared';
import { provideTestHttp, signInAs } from '../../../../core/auth/session.testing';
import { ToastService } from '../../../../shared/ui/toast/toast.service';
import { enduroStartGridUrl } from '../events-api';
import { settle } from '../events.testing';
import { EnduroGrid } from './enduro-grid';

const EVENT = 'ev-1';
const CATEGORY = 'ec-enduro';
const DAY = '2027-03-13';
const URL = enduroStartGridUrl(EVENT, CATEGORY, DAY);

const pos = (position: number, raceNumber: string, startAt: string, patch: Partial<EnduroStartPositionDto> = {}): EnduroStartPositionDto => ({
  position,
  startAt,
  registrationId: `r${raceNumber}`,
  raceNumber,
  pilotName: `Piloto ${raceNumber}`,
  team: null,
  inspectionStatus: 'APPROVED',
  active: true,
  ...patch,
});

function grid(patch: Partial<EnduroStartGridDto> = {}): EnduroStartGridDto {
  return {
    eventName: 'Enduro da Serra',
    categoryName: 'Enduro Pro',
    day: DAY,
    days: [DAY],
    timeZone: 'America/Sao_Paulo',
    generated: null,
    positions: [],
    missing: [],
    stale: false,
    confirmedCount: 2,
    canGenerate: true,
    lockedReason: null,
    canAppend: false,
    nextStartAt: null,
    ...patch,
  };
}

const GENERATED: EnduroStartGridDto = grid({
  generated: {
    method: 'RACE_NUMBER',
    seed: null,
    firstStart: '08:00',
    intervalSeconds: 120,
    ridersPerSlot: 1,
    generatedAt: '2027-03-12T20:00:00.000Z',
    generatedBy: { id: 'u', name: 'Paulo Ribeiro' },
  },
  // 08:00 e 08:02 em America/Sao_Paulo (UTC-3).
  positions: [pos(1, '12', '2027-03-13T11:00:00.000Z', { team: 'Equipe Serra' }), pos(2, '27', '2027-03-13T11:02:00.000Z', { inspectionStatus: 'PENDING' })],
  canAppend: true,
  nextStartAt: '2027-03-13T11:04:00.000Z',
});

const LUCAS = { registrationId: 'r88', raceNumber: '88', pilotName: 'Lucas Andrade', team: null, inspectionStatus: 'PENDING' } as const;
/** Lucas confirmou depois do grid: está fora dele. */
const LATE: EnduroStartGridDto = { ...GENERATED, stale: true, missing: [LUCAS] };

describe('EnduroGrid (grid de largada do enduro)', () => {
  let http: HttpTestingController;
  let el: HTMLElement;

  beforeAll(() => {
    HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) {
      this.open = true;
    };
    HTMLDialogElement.prototype.close ??= function (this: HTMLDialogElement) {
      this.open = false;
    };
  });

  async function setup(response: EnduroStartGridDto) {
    TestBed.configureTestingModule({ providers: [provideRouter([]), provideTestHttp()] });
    http = TestBed.inject(HttpTestingController);
    await signInAs('SECRETARY');
    const fixture = TestBed.createComponent(EnduroGrid);
    fixture.componentRef.setInput('id', EVENT);
    fixture.componentRef.setInput('eventCategoryId', CATEGORY);
    fixture.componentRef.setInput('day', DAY);
    fixture.detectChanges();
    await settle();
    http.expectOne(URL).flush(response);
    await settle();
    await fixture.whenStable();
    el = fixture.nativeElement as HTMLElement;
    return fixture;
  }
  const button = (text: string) => [...el.querySelectorAll('button')].find((b) => b.textContent?.trim() === text);
  const input = (label: string) => {
    const l = [...el.querySelectorAll('label')].find((x) => x.textContent?.replace(/\*/g, '').trim() === label)!;
    return el.querySelector<HTMLInputElement & HTMLSelectElement>(`#${l.htmlFor}`)!;
  };
  const rows = () => [...el.querySelectorAll('tbody tr')].map((tr) => [...tr.querySelectorAll('td')].map((td) => td.textContent?.trim()));

  it('sem grid: mostra os padrões, gera enviando os parâmetros e exibe horários no fuso do evento', async () => {
    const fixture = await setup(grid());
    expect(el.querySelector('h1')?.textContent).toContain('Grid de largada - Enduro Pro');
    expect(el.textContent).toContain('Sem grid (opcional)');
    expect(input('Primeira largada (HH:mm)').value).toBe('08:00');
    expect(input('Intervalo (segundos)').value).toBe('60');
    expect(input('Pilotos por horário').value).toBe('1');
    expect(input('Ordem de largada').value).toBe('GRID_DRAW');
    expect(button('Baixar PDF')).toBeUndefined();

    button('Gerar grid')!.click();
    await settle();
    const req = http.expectOne(URL);
    expect(req.request.method).toBe('POST');
    expect(req.request.body).toEqual({ method: 'GRID_DRAW', firstStart: '08:00', intervalSeconds: 60, ridersPerSlot: 1 });
    req.flush(GENERATED);
    await settle();
    await fixture.whenStable();
    expect(el.querySelector('caption')?.textContent).toContain('Enduro Pro');
    // 11:00Z aparece como 08:00 (fuso do evento), não como 11:00.
    expect(rows()[0]).toEqual(['08:00', '12', 'Piloto 12', 'Equipe Serra', 'Aprovada']);
    expect(rows()[1][0]).toBe('08:02');
    expect(rows()[1][4]).toBe('Sem vistoria');
    expect(el.textContent).toContain('Pronto');
    expect(button('Baixar PDF')).toBeDefined();
  });

  it('com grid: o formulário abre com os parâmetros da última geração e gerar de novo pede confirmação', async () => {
    const fixture = await setup(GENERATED);
    expect(input('Intervalo (segundos)').value).toBe('120');
    expect(input('Ordem de largada').value).toBe('RACE_NUMBER');
    button('Gerar de novo')!.click();
    await fixture.whenStable();
    expect(el.querySelector('dialog')!.open).toBe(true);
    http.expectNone(URL);
    [...el.querySelectorAll<HTMLButtonElement>('dialog button')].find((b) => b.textContent?.trim() === 'Gerar de novo')!.click();
    await settle();
    expect(http.expectOne(URL).request.method).toBe('POST');
  });

  it('valida o formulário antes de enviar', async () => {
    const fixture = await setup(grid());
    const interval = input('Intervalo (segundos)');
    interval.value = '45';
    interval.dispatchEvent(new Event('input'));
    await fixture.whenStable();
    button('Gerar grid')!.click();
    await settle();
    await fixture.whenStable();
    http.expectNone(URL);
    expect(el.textContent).toContain('múltiplos de 30');
  });

  it('bloqueado: mostra o motivo no lugar do formulário', async () => {
    await setup({ ...GENERATED, canGenerate: false, lockedReason: 'Já há passagens de CH lançadas neste dia; o grid não pode mais ser gerado de novo.' });
    expect(el.textContent).toContain('Já há passagens de CH lançadas neste dia');
    // O "Gerar de novo" do diálogo de confirmação existe sempre; o do formulário não.
    expect(el.querySelector('form[novalidate]')).toBeNull();
    expect(button('Baixar PDF')).toBeDefined();
  });

  it('desatualizado: lista quem confirmou depois e marca quem saiu', async () => {
    await setup({
      ...GENERATED,
      stale: true,
      positions: [pos(1, '12', '2027-03-13T11:00:00.000Z'), pos(2, '27', '2027-03-13T11:02:00.000Z', { active: false })],
      missing: [LUCAS],
    });
    expect(el.textContent).toContain('Grid desatualizado');
    expect(el.textContent).toContain('1 piloto confirmou depois que o grid foi gerado');
    expect(el.querySelector('[data-testid="missing"]')?.textContent).toContain('nº 88 Lucas Andrade');
    expect(rows()[1][4]).toBe('Saiu da categoria');
  });

  describe('incluir no fim do grid', () => {
    const appendUrl = `${URL}/append`;
    const missingButton = () => el.querySelector<HTMLButtonElement>('[data-testid="missing"] button');
    const confirmAppend = () => [...el.querySelectorAll<HTMLButtonElement>('dialog button')].find((b) => b.textContent?.trim() === 'Incluir no fim do grid')!;

    it('o botão aparece na linha de quem está fora do grid; a confirmação mostra o horário que ele recebe', async () => {
      const fixture = await setup(LATE);
      expect(missingButton()?.textContent?.trim()).toBe('Incluir no fim do grid');
      expect(missingButton()?.getAttribute('aria-label')).toBe('Incluir no fim do grid: nº 88 Lucas Andrade');
      missingButton()!.click();
      await fixture.whenStable();
      const dialog = [...el.querySelectorAll('dialog')].find((d) => d.open)!;
      // 11:04Z = 08:04 em America/Sao_Paulo (UTC-3).
      expect(dialog.textContent).toContain('#88 Lucas Andrade larga às 08:04, no fim do grid.');
      http.expectNone(appendUrl);
    });

    it('intervalo de 30 s: tabela e confirmação com segundos em todas as linhas (uma precisão para o grid todo)', async () => {
      const fixture = await setup({
        ...LATE,
        generated: { ...GENERATED.generated!, intervalSeconds: 30 },
        positions: [pos(1, '12', '2027-03-13T11:00:00.000Z'), pos(2, '27', '2027-03-13T11:00:30.000Z')],
        nextStartAt: '2027-03-13T11:01:00.000Z',
      });
      expect(rows().map((r) => r[0])).toEqual(['08:00:00', '08:00:30']);
      missingButton()!.click();
      await fixture.whenStable();
      expect(el.textContent).toContain('larga às 08:01:00, no fim do grid.');
    });

    it('confirmar chama a API e a lista atualiza', async () => {
      const fixture = await setup(LATE);
      const toasts = TestBed.inject(ToastService);
      missingButton()!.click();
      await fixture.whenStable();
      confirmAppend().click();
      await settle();
      const req = http.expectOne(appendUrl);
      expect(req.request.method).toBe('POST');
      expect(req.request.body).toEqual({ registrationId: 'r88' });
      // A API gravou 08:06 (outro piloto entrou às 08:04 antes): o aviso e a tabela mostram o horário gravado.
      req.flush({
        ...GENERATED,
        positions: [
          ...GENERATED.positions,
          pos(3, '90', '2027-03-13T11:04:00.000Z'),
          pos(4, '88', '2027-03-13T11:06:00.000Z', { pilotName: 'Lucas Andrade', inspectionStatus: 'PENDING' }),
        ],
        nextStartAt: '2027-03-13T11:08:00.000Z',
      });
      await settle();
      await fixture.whenStable();
      expect(el.querySelector('[data-testid="missing"]')).toBeNull();
      expect(rows()[3]).toEqual(['08:06', '88', 'Lucas Andrade', '-', 'Sem vistoria']);
      expect(rows()[1][0]).toBe('08:02');
      expect(el.textContent).toContain('Pronto');
      expect(toasts.toasts().map((t) => [t.message, t.tone])).toContainEqual(['#88 Lucas Andrade incluído no fim do grid, larga às 08:06.', 'ok']);
    });

    it('erro da API aparece em toast; 409 recarrega o grid (outra pessoa já incluiu o piloto)', async () => {
      const fixture = await setup(LATE);
      const toasts = TestBed.inject(ToastService);
      missingButton()!.click();
      await fixture.whenStable();
      confirmAppend().click();
      await settle();
      http
        .expectOne(appendUrl)
        .flush({ code: 'ENDURO_GRID_LOCKED', message: 'Este dia já foi oficializado; o grid não pode mais ser alterado.' }, { status: 409, statusText: 'Conflict' });
      // Sem whenStable aqui: com o GET da recarga pendente o app nunca fica "estável".
      await settle();
      fixture.detectChanges();
      await settle();
      expect(toasts.toasts().map((t) => [t.message, t.tone])).toContainEqual(['Este dia já foi oficializado; o grid não pode mais ser alterado.', 'danger']);
      const reload = http.expectOne(URL);
      expect(reload.request.method).toBe('GET');
      reload.flush({
        ...GENERATED,
        positions: [...GENERATED.positions, pos(3, '88', '2027-03-13T11:04:00.000Z', { pilotName: 'Lucas Andrade' })],
        nextStartAt: '2027-03-13T11:06:00.000Z',
      });
      await settle();
      await fixture.whenStable();
      expect(el.querySelector('[data-testid="missing"]')).toBeNull();
      expect(rows()[2]).toEqual(['08:04', '88', 'Lucas Andrade', '-', 'Aprovada']);
    });

    it('erro que não é 409 aparece em toast e não recarrega', async () => {
      const fixture = await setup(LATE);
      const toasts = TestBed.inject(ToastService);
      missingButton()!.click();
      await fixture.whenStable();
      confirmAppend().click();
      await settle();
      http.expectOne(appendUrl).flush({ code: 'INTERNAL', message: 'x' }, { status: 500, statusText: 'Server Error' });
      await settle();
      await fixture.whenStable();
      expect(toasts.toasts().map((t) => t.tone)).toContain('danger');
      http.expectNone(URL);
      expect(el.querySelector('[data-testid="missing"]')?.textContent).toContain('nº 88 Lucas Andrade');
    });

    it('sem poder incluir (dia oficializado): a lista aparece sem o botão', async () => {
      await setup({ ...LATE, canAppend: false, canGenerate: false, lockedReason: 'Este dia já foi oficializado; o grid não pode mais ser alterado.' });
      expect(el.querySelector('[data-testid="missing"]')?.textContent).toContain('nº 88 Lucas Andrade');
      expect(missingButton()).toBeNull();
    });
  });

  it('erro da API ao gerar aparece na tela', async () => {
    const fixture = await setup(grid());
    button('Gerar grid')!.click();
    await settle();
    http.expectOne(URL).flush({ code: 'ENDURO_GRID_EMPTY', message: 'Não há inscritos confirmados nesta categoria.' }, { status: 409, statusText: 'Conflict' });
    await settle();
    await fixture.whenStable();
    expect(el.querySelector('[role="alert"]')?.textContent).toContain('Não há inscritos confirmados');
  });

  it('trocar de dia mantém as abas na tela enquanto carrega e se o GET falhar', async () => {
    const DAY2 = '2027-03-14';
    const fixture = await setup(grid({ days: [DAY, DAY2] }));
    const tabs = () => el.querySelectorAll('[role="tab"]').length;
    expect(tabs()).toBe(2);
    fixture.componentRef.setInput('day', DAY2);
    fixture.detectChanges();
    await settle();
    const pending = http.expectOne(enduroStartGridUrl(EVENT, CATEGORY, DAY2));
    // Sem whenStable aqui: com a requisição pendente o app nunca fica "estável".
    fixture.detectChanges();
    expect(tabs()).toBe(2);
    pending.flush({ code: 'X', message: 'Falhou' }, { status: 500, statusText: 'Server Error' });
    await settle();
    await fixture.whenStable();
    expect(tabs()).toBe(2);
    expect(el.textContent).toContain('Não foi possível carregar o grid');
  });

  it('resposta de gerar de um dia antigo não é aplicada ao dia atual', async () => {
    const DAY2 = '2027-03-14';
    const fixture = await setup(grid({ days: [DAY, DAY2] }));
    button('Gerar grid')!.click();
    await settle();
    const post = http.expectOne(URL);
    fixture.componentRef.setInput('day', DAY2);
    fixture.detectChanges();
    await settle();
    const get2 = http.expectOne(enduroStartGridUrl(EVENT, CATEGORY, DAY2));
    post.flush(GENERATED);
    await settle();
    get2.flush(grid({ day: DAY2, days: [DAY, DAY2] }));
    await settle();
    await fixture.whenStable();
    expect(rows()).toEqual([]);
    expect(el.textContent).toContain('Sem grid (opcional)');
  });

  it('Baixar PDF pede o arquivo da rota .pdf', async () => {
    const fixture = await setup(GENERATED);
    button('Baixar PDF')!.click();
    await settle();
    const req = http.expectOne(`${URL}.pdf`);
    expect(req.request.responseType).toBe('blob');
    req.flush(new Blob(['%PDF']), { headers: { 'content-disposition': 'attachment; filename="grid.pdf"' } });
    await settle();
    await fixture.whenStable();
  });
});
