import { type ComponentFixture, TestBed } from '@angular/core/testing';
import { HttpTestingController } from '@angular/common/http/testing';
import { provideRouter } from '@angular/router';
import type { CategoryDayDetailDto } from '@mxpro/shared';
import { provideTestHttp, signInAs } from '../../../../core/auth/session.testing';
import { ToastService } from '../../../../shared/ui/toast/toast.service';
import { EVENTS_URL } from '../../events/events-api';
import { settle } from '../../events/events.testing';
import { ResultsApi, categoryDayUrl } from '../results-api';
import { HEAT_ID, LAP_EVENT_ID, PENALTY_EVENT_ID, REG_14, REG_33, REVIEW_EVENT, detailDto, revisionDto } from '../results.testing';
import { ResultReview } from './result-review';

const EVENT = REVIEW_EVENT;
const EC = detailDto().summary.eventCategoryId;
const DAY = '2099-03-13';
const DETAIL_URL = categoryDayUrl(EVENT.id, EC, DAY);
const heatUrl = (path: string) => `${EVENTS_URL}/${EVENT.id}/heats/${HEAT_ID}/${path}`;

describe('ResultReview (/painel/resultados/:eventId/:eventCategoryId/:day)', () => {
  let http: HttpTestingController;
  let fixture: ComponentFixture<ResultReview>;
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

  async function setup(detail: CategoryDayDetailDto = detailDto()) {
    TestBed.configureTestingModule({ providers: [provideRouter([]), provideTestHttp()] });
    http = TestBed.inject(HttpTestingController);
    await signInAs('ORGANIZER');
    fixture = TestBed.createComponent(ResultReview);
    fixture.componentRef.setInput('eventId', EVENT.id);
    fixture.componentRef.setInput('eventCategoryId', EC);
    fixture.componentRef.setInput('day', DAY);
    fixture.detectChanges();
    await settle();
    http.expectOne(`${EVENTS_URL}/${EVENT.id}`).flush(EVENT);
    http.expectOne(DETAIL_URL).flush(detail);
    await stable();
    el = fixture.nativeElement as HTMLElement;
  }

  /**
   * Espera as respostas já entregues e atualiza a tela. Não usa `whenStable()`: com um POST ainda sem
   * resposta (o caso que os testes de clique duplo verificam), a app nunca fica "estável".
   */
  async function stable() {
    await settle();
    TestBed.tick();
    await settle();
    TestBed.tick();
  }

  const text = (node: Element | null | undefined) => node?.textContent?.replace(/\s+/g, ' ').trim() ?? '';
  const button = (label: string, root: ParentNode = el) =>
    [...root.querySelectorAll<HTMLButtonElement>('button')].find((b) => text(b).startsWith(label) || b.getAttribute('aria-label')?.startsWith(label));
  const openDialog = () => el.querySelector<HTMLDialogElement>('dialog[open]')!;
  async function type(field: HTMLInputElement | HTMLTextAreaElement, value: string) {
    field.value = value;
    field.dispatchEvent(new Event('input'));
    await stable();
  }
  const reasonField = () => openDialog().querySelector<HTMLTextAreaElement>('textarea')!;
  const submitButton = () => openDialog().querySelector<HTMLButtonElement>('button[type=submit]')!;
  const toasts = () => TestBed.inject(ToastService).toasts();

  /** Resposta da API para uma correção aceita; depois, o detalhe é recarregado. */
  async function accept(url: string, reload: CategoryDayDetailDto = detailDto()) {
    const req = http.expectOne(url);
    req.flush({ accepted: ['x'] });
    await stable();
    http.expectOne(DETAIL_URL).flush(reload);
    await stable();
    return req;
  }

  it('mostra cabeçalho, tabela da bateria com TOTAL e PEN., geral do dia e as não identificadas', async () => {
    await setup();
    expect(text(el.querySelector('h1'))).toContain('MX1');
    expect(text(el.querySelector('header'))).toContain('Pronta para oficializar');
    const heat = el.querySelector('[data-heat="' + HEAT_ID + '"]')!;
    expect(text(heat)).toContain('Bateria 1');
    const pilot14 = [...heat.querySelectorAll('tbody tr')].find((tr) => text(tr).includes('Ricardo Martins da Silva'))!;
    expect(text(pilot14)).toContain('3:14.300'); // TOTAL
    expect(text(pilot14)).toContain('+12.8'); // DIF.
    expect(text(pilot14)).toContain('+10 s'); // PEN.
    expect(text(el.querySelector('[data-section="day"]'))).toContain('Geral do dia');
    expect(text(el.querySelector('[data-section="day"]'))).toContain('25');
    const unresolved = el.querySelector('[data-section="unresolved"]')!;
    expect(text(unresolved)).toContain('Passagens não identificadas');
    expect(text(unresolved)).toContain('99');
    expect(text(unresolved)).toContain('2'); // 2 lançamentos
  });

  it('vincular envia { raceNumber, registrationId, reason } e recarrega', async () => {
    await setup();
    button('Vincular a…')!.click();
    await stable();
    const search = openDialog().querySelector<HTMLInputElement>('input[type=search]')!;
    await type(search, 'bruno');
    const options = [...openDialog().querySelectorAll<HTMLInputElement>('input[type=radio]')];
    expect(options).toHaveLength(1);
    options[0]!.click();
    await stable();
    await type(reasonField(), 'Piloto fora do grid');
    submitButton().click();
    await stable();
    const req = await accept(heatUrl('unidentified/link'));
    expect(req.request.body).toEqual({ raceNumber: '99', registrationId: REG_33, reason: 'Piloto fora do grid' });
    expect(openDialog()).toBeNull();
  });

  it('busca do vínculo também acha por número', async () => {
    await setup();
    button('Vincular a…')!.click();
    await stable();
    await type(openDialog().querySelector<HTMLInputElement>('input[type=search]')!, '14');
    expect(text(openDialog().querySelector('fieldset'))).toContain('Ricardo Martins da Silva');
    expect(text(openDialog().querySelector('fieldset'))).not.toContain('Bruno Costa');
  });

  it('motivo com 4 caracteres deixa o botão desabilitado; com 5, habilitado', async () => {
    await setup();
    button('Desclassificar 27')!.click();
    await stable();
    expect(text(openDialog())).toContain('Este motivo aparece no PDF público.');
    await type(reasonField(), 'abcd');
    expect(submitButton().disabled).toBe(true);
    expect(text(openDialog())).toContain('4/200');
    await type(reasonField(), 'abcde');
    expect(submitButton().disabled).toBe(false);
  });

  it('penalidade 1:05 vira penaltyMs 65000; 1,5 mostra a mensagem de formato', async () => {
    await setup();
    button('Penalidade 14')!.click();
    await stable();
    const time = openDialog().querySelector<HTMLInputElement>('input[type=text]')!;
    // O teclado numérico do iOS não tem ":"; o campo precisa aceitar m:ss.
    expect(time.getAttribute('inputmode')).toBeNull();
    await type(time, '1,5');
    await type(reasonField(), 'Corte de pista');
    expect(text(openDialog())).toContain('Use segundos (10) ou minutos (1:05).');
    expect(submitButton().disabled).toBe(true);
    await type(time, '1:05');
    expect(text(openDialog())).not.toContain('Use segundos (10) ou minutos (1:05).');
    submitButton().click();
    await stable();
    const req = await accept(heatUrl('corrections/penalty'));
    expect(req.request.body).toEqual({ registrationId: REG_14, penaltyMs: 65_000, reason: 'Corte de pista' });
  });

  it('Desfazer… lista os eventos do piloto e envia o escolhido', async () => {
    await setup();
    expect(button('Desfazer lançamento de 27')!.disabled).toBe(true); // 27 não tem lançamento desfazível
    button('Desfazer lançamento de 14')!.click();
    await stable();
    const options = [...openDialog().querySelectorAll<HTMLInputElement>('input[type=radio]')];
    expect(options).toHaveLength(2);
    expect(text(openDialog())).toContain('Corte de pista');
    options.find((o) => o.value === PENALTY_EVENT_ID)!.click();
    await type(reasonField(), 'Penalidade lançada errado');
    submitButton().click();
    await stable();
    const req = await accept(heatUrl('corrections/undo'));
    expect(req.request.body).toEqual({ eventId: PENALTY_EVENT_ID, reason: 'Penalidade lançada errado' });
    expect(LAP_EVENT_ID).not.toBe(PENALTY_EVENT_ID);
  });

  it('dois cliques rápidos no confirmar geram um único POST', async () => {
    await setup();
    button('Desclassificar 27')!.click();
    await stable();
    await type(reasonField(), 'Conduta antidesportiva');
    submitButton().click();
    submitButton().click();
    await stable();
    expect(submitButton().disabled).toBe(true); // enquanto a chamada não volta
    expect(button('Penalidade 14')!.disabled).toBe(true);
    await accept(heatUrl('corrections/dsq'));
    http.verify();
  });

  it('descartar envia { raceNumber, reason }', async () => {
    await setup();
    button('Descartar')!.click();
    await stable();
    await type(reasonField(), 'Leitura falsa do transponder');
    submitButton().click();
    await stable();
    const req = await accept(heatUrl('unidentified/discard'));
    expect(req.request.body).toEqual({ raceNumber: '99', reason: 'Leitura falsa do transponder' });
  });

  it('Oficializar desabilitado com não identificadas, com a dica do motivo', async () => {
    await setup();
    const officialize = button('Oficializar')!;
    expect(officialize.disabled).toBe(true);
    expect(text(el)).toContain('Vincule ou descarte as passagens não identificadas antes de oficializar.');
  });

  it('Oficializar desabilitado com baterias em andamento', async () => {
    await setup(detailDto({ state: 'PENDING', unresolvedCount: 0 }, { unresolved: [] }));
    expect(button('Oficializar')!.disabled).toBe(true);
    expect(text(el)).toContain('Ainda há baterias desta categoria em andamento neste dia.');
  });

  it('confirmar oficializar faz o POST e o estado vira "Oficial · Rev. 1"', async () => {
    await setup(detailDto({ unresolvedCount: 0 }, { unresolved: [] }));
    button('Oficializar')!.click();
    await stable();
    const dialog = openDialog();
    expect(text(dialog)).toContain('Depois de oficializar, correções exigem reabrir.');
    expect(text(dialog)).toContain('Rafael Menezes'); // pódio da geral do dia
    submitButton().click();
    await stable();
    const req = http.expectOne(`${DETAIL_URL}/officialize`);
    expect(req.request.method).toBe('POST');
    req.flush(revisionDto());
    await stable();
    http.expectOne(DETAIL_URL).flush(detailDto({ state: 'OFFICIAL', unresolvedCount: 0, current: revisionDto() }, { unresolved: [], revisions: [revisionDto()] }));
    await stable();
    expect(text(el.querySelector('header'))).toContain('Oficial · Rev. 1');
    expect(button('Oficializar')).toBeUndefined();
    expect(button('Reabrir')).toBeDefined();
  });

  it('409 UNRESOLVED_PASSES no oficializar mostra a mensagem e recarrega o detalhe', async () => {
    await setup(detailDto({ unresolvedCount: 0 }, { unresolved: [] }));
    button('Oficializar')!.click();
    await stable();
    submitButton().click();
    await stable();
    http
      .expectOne(`${DETAIL_URL}/officialize`)
      .flush({ code: 'UNRESOLVED_PASSES', message: 'Há passagens não identificadas nesta categoria.' }, { status: 409, statusText: 'Conflict' });
    await stable();
    expect(toasts().map((t) => t.message)).toContain('Há passagens não identificadas nesta categoria.');
    http.expectOne(DETAIL_URL).flush(detailDto());
    await stable();
    expect(text(el.querySelector('[data-section="unresolved"]'))).toContain('99');
  });

  it('reabrir com motivo curto fica bloqueado; com 10 caracteres envia o motivo', async () => {
    const official = revisionDto();
    await setup(detailDto({ state: 'OFFICIAL', unresolvedCount: 0, current: official }, { unresolved: [], revisions: [official] }));
    button('Reabrir')!.click();
    await stable();
    await type(reasonField(), 'Corrigir');
    expect(submitButton().disabled).toBe(true);
    await type(reasonField(), 'Corrigir a volta do 14');
    submitButton().click();
    await stable();
    const req = http.expectOne(`${EVENTS_URL}/${EVENT.id}/official-results/${official.id}/reopen`);
    expect(req.request.body).toEqual({ reason: 'Corrigir a volta do 14' });
    req.flush({ ...official, reopenedAt: Date.now(), reopenedBy: 'Marina Duarte', reopenReason: 'Corrigir a volta do 14' });
    await stable();
    http.expectOne(DETAIL_URL).flush(detailDto({ unresolvedCount: 0 }, { unresolved: [] }));
    await stable();
    expect(button('Oficializar')).toBeDefined();
  });

  it('aviso de eventos atrasados aparece com lateEventCount 2, com o botão Reabrir', async () => {
    const official = revisionDto();
    await setup(detailDto({ state: 'OFFICIAL', unresolvedCount: 0, current: official, lateEventCount: 2, heatsChanged: true }, { unresolved: [], revisions: [official] }));
    const warnings = [...el.querySelectorAll('[data-warning]')];
    expect(warnings.map(text).join(' ')).toContain('2 eventos chegaram depois da oficialização');
    expect(warnings.map(text).join(' ')).toContain('As baterias deste dia mudaram depois da oficialização');
    for (const w of warnings) expect(button('Reabrir', w)).toBeDefined();
  });

  it('sem eventos atrasados, sem aviso', async () => {
    await setup();
    expect(el.querySelector('[data-warning]')).toBeNull();
  });

  it('categoria oficial: correções desabilitadas até reabrir', async () => {
    const official = revisionDto();
    await setup(detailDto({ state: 'OFFICIAL', unresolvedCount: 0, current: official }, { unresolved: [], revisions: [official] }));
    expect(button('Penalidade 14')!.disabled).toBe(true);
    expect(button('Desclassificar 14')!.disabled).toBe(true);
  });

  it('409 CATEGORY_DAY_OFFICIAL vira toast com a mensagem', async () => {
    await setup();
    button('Desclassificar 14')!.click();
    await stable();
    await type(reasonField(), 'Conduta antidesportiva');
    submitButton().click();
    await stable();
    const message = 'Esta categoria já foi oficializada neste dia. Reabra para corrigir.';
    http.expectOne(heatUrl('corrections/dsq')).flush({ code: 'CATEGORY_DAY_OFFICIAL', message }, { status: 409, statusText: 'Conflict' });
    await stable();
    expect(toasts()).toContainEqual(expect.objectContaining({ message, tone: 'danger' }));
    expect(submitButton().disabled).toBe(false); // pode tentar de novo ou cancelar
    // Oficializada em outra aba: a tela recarrega e as correções ficam desabilitadas.
    const official = revisionDto();
    http.expectOne(DETAIL_URL).flush(detailDto({ state: 'OFFICIAL', unresolvedCount: 0, current: official }, { unresolved: [], revisions: [official] }));
    await stable();
    expect(button('Desclassificar 14')!.disabled).toBe(true);
  });

  it('geral do dia: pontos de quem foi classificado; DSQ, NC e DNS no lugar dos outros (igual ao público)', async () => {
    const base = detailDto();
    const cell = (status: 'DSQ' | 'NOT_CLASSIFIED' | 'DNS') => [{ heatId: HEAT_ID, status, position: null, points: 0 }];
    const extra = [
      { position: null, raceNumber: '31', displayName: 'Carlos Lima', team: null, totalPoints: 0, heats: cell('DSQ') },
      { position: null, raceNumber: '32', displayName: 'Diego Souza', team: null, totalPoints: 0, heats: cell('NOT_CLASSIFIED') },
      { position: null, raceNumber: '33', displayName: 'Eduardo Reis', team: null, totalPoints: 0, heats: cell('DNS') },
    ];
    await setup({ ...base, day: { ...base.day, rows: [...base.day.rows, ...extra] } });
    const dayRows = [...el.querySelectorAll('[data-section="day"] tbody tr')];
    const cellOf = (raceNumber: string) => [...dayRows.find((tr) => text(tr).includes(raceNumber === '31' ? 'Carlos' : raceNumber === '32' ? 'Diego' : 'Eduardo'))!.querySelectorAll('td.num')].map(text);
    expect(cellOf('31')).toContain('DSQ');
    expect(cellOf('32')).toContain('NC');
    expect(cellOf('33')).toContain('DNS');
  });

  it('histórico de revisões mostra quem, quando, o motivo da reabertura e baixa PDF e planilha', async () => {
    const rev1 = revisionDto({ id: 'rev-1', reopenedAt: Date.UTC(2099, 2, 13, 21, 0), reopenedBy: 'Marina Duarte', reopenReason: 'Volta do 14 lançada depois' });
    const rev2 = revisionDto({ id: 'rev-2', revision: 2, officializedAt: Date.UTC(2099, 2, 13, 22, 0) });
    await setup(detailDto({ state: 'OFFICIAL', unresolvedCount: 0, current: rev2 }, { unresolved: [], revisions: [rev1, rev2] }));
    const history = el.querySelector('[data-section="history"]')!;
    expect(text(history)).toContain('Volta do 14 lançada depois');
    expect(text(history)).toContain('Marina Duarte');
    expect(text(history)).toContain('13/03 17:00'); // 20:00 UTC no fuso do evento
    const download = vi.spyOn(TestBed.inject(ResultsApi), 'downloadOfficial').mockResolvedValue(undefined);
    button('Baixar o PDF da revisão 1', history)!.click();
    await stable();
    button('Baixar a planilha da revisão 2', history)!.click();
    await stable();
    expect(download).toHaveBeenNthCalledWith(1, EVENT.id, 'rev-1', 'pdf');
    expect(download).toHaveBeenNthCalledWith(2, EVENT.id, 'rev-2', 'xlsx');
  });

  it('download em andamento: PDF e Planilha desabilitados e um segundo clique não baixa de novo', async () => {
    const rev = revisionDto({ id: 'rev-1' });
    await setup(detailDto({ state: 'OFFICIAL', unresolvedCount: 0, current: rev }, { unresolved: [], revisions: [rev] }));
    const history = el.querySelector('[data-section="history"]')!;
    let finish!: () => void;
    const download = vi.spyOn(TestBed.inject(ResultsApi), 'downloadOfficial').mockReturnValue(new Promise<void>((resolve) => (finish = resolve)));
    button('Baixar o PDF da revisão 1', history)!.click();
    button('Baixar o PDF da revisão 1', history)!.click(); // antes da tela atualizar
    await stable();
    expect(button('Baixar o PDF da revisão 1', history)!.disabled).toBe(true);
    expect(button('Baixar a planilha da revisão 1', history)!.disabled).toBe(true);
    expect(download).toHaveBeenCalledTimes(1);
    finish();
    await stable();
    expect(button('Baixar o PDF da revisão 1', history)!.disabled).toBe(false);
  });

  it('bateria mista: penalidade na tabela da MX2 vai para o #7 da MX2, mesmo com o #7 da MX1 na mesma bateria', async () => {
    const MX1_CAT = '019a8f00-0000-7000-8000-0000000001a0';
    const MX2_CAT = '019a8f00-0000-7000-8000-0000000001a2';
    const MX1_7 = '019a8f00-0000-7000-8000-0000000007a0'; // vem antes na ordem da API (mesmo nº, id menor)
    const MX2_7 = '019a8f00-0000-7000-8000-0000000007a1';
    const base = detailDto({ categoryId: MX2_CAT, categoryName: 'MX2', unresolvedCount: 0 }, { unresolved: [], events: [] });
    const heat = base.heats[0]!;
    const dns = { position: null, raceNumber: '7', displayName: 'Piloto 7', team: null, laps: 0, bestLapMs: null, lastLapMs: null, totalTimeMs: null, gap: null, status: 'DNS' as const, penaltyMs: 0 };
    const mixed: CategoryDayDetailDto = {
      ...base,
      heats: [
        {
          ...heat,
          categories: [
            { ...heat.categories[0]!, categoryId: MX1_CAT, categoryName: 'MX1', rows: [{ ...dns, position: 1, laps: 3, status: 'CLASSIFIED' as const }] },
            { ...heat.categories[0]!, categoryId: MX2_CAT, categoryName: 'MX2', rows: [dns] },
          ],
          people: [
            { registrationId: MX1_7, raceNumber: '7', fullName: 'Diego Souza', team: null, categoryId: MX1_CAT },
            { registrationId: MX2_7, raceNumber: '7', fullName: 'Paulo Lima', team: null, categoryId: MX2_CAT },
          ],
        },
      ],
    };
    await setup(mixed);
    const table = el.querySelector('[data-heat="' + HEAT_ID + '"]')!;
    expect(text(table)).toContain('Paulo Lima');
    expect(text(table)).not.toContain('Diego Souza');
    button('Penalidade 7')!.click();
    await stable();
    await type(openDialog().querySelector<HTMLInputElement>('input[type=text]')!, '10');
    await type(reasonField(), 'Largada queimada');
    submitButton().click();
    await stable();
    const req = await accept(heatUrl('corrections/penalty'));
    expect(req.request.body).toEqual({ registrationId: MX2_7, penaltyMs: 10_000, reason: 'Largada queimada' });
  });

  it('mesmo nº na mesma categoria: cada linha acha o piloto pelo registrationId da linha', async () => {
    const CAT = '019a8f00-0000-7000-8000-0000000001a2';
    const ANA = '019a8f00-0000-7000-8000-0000000007b0';
    const BIA = '019a8f00-0000-7000-8000-0000000007b1';
    const base = detailDto({ categoryId: CAT, categoryName: 'MX2', unresolvedCount: 0 }, { unresolved: [], events: [] });
    const heat = base.heats[0]!;
    const row = { position: 1, raceNumber: '7', displayName: 'x', team: null, laps: 3, bestLapMs: null, lastLapMs: null, totalTimeMs: null, gap: null, status: 'CLASSIFIED' as const, penaltyMs: 0 };
    await setup({
      ...base,
      heats: [
        {
          ...heat,
          categories: [{ ...heat.categories[0]!, categoryId: CAT, categoryName: 'MX2', rows: [{ ...row, registrationId: BIA }, { ...row, position: 2, registrationId: ANA }] }],
          people: [
            { registrationId: ANA, raceNumber: '7', fullName: 'Ana Souza', team: null, categoryId: CAT },
            { registrationId: BIA, raceNumber: '7', fullName: 'Bia Lima', team: null, categoryId: CAT },
          ],
        },
      ],
    });
    const names = [...el.querySelectorAll('[data-heat="' + HEAT_ID + '"] tbody tr')].map((tr) => text(tr));
    expect(names[0]).toContain('Bia Lima');
    expect(names[1]).toContain('Ana Souza');
  });

  it('linha sem inscrição da categoria: sem ações (nunca cai no nº sozinho)', async () => {
    const base = detailDto({ unresolvedCount: 0 }, { unresolved: [] });
    const heat = base.heats[0]!;
    const otherCategory = heat.people.map((p) => (p.raceNumber === '27' ? { ...p, categoryId: 'outra-categoria' } : p));
    await setup({ ...base, heats: [{ ...heat, people: otherCategory }] });
    expect(button('Penalidade 27')).toBeUndefined();
    expect(button('Desclassificar 27')).toBeUndefined();
    expect(button('Penalidade 14')).toBeDefined();
  });
});
