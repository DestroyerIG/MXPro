import { HttpTestingController } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import type { EnduroGridDto, EnduroGridRowDto, Role } from '@mxpro/shared';
import { provideTestHttp, signInAs } from '../../../../core/auth/session.testing';
import { settle } from '../../events/events.testing';
import { ResultsApi, enduroGridUrl } from '../results-api';
import { ENDURO_RETRY_DELAYS_MS, ENDURO_SAVE_DEBOUNCE_MS, EnduroTimes } from './enduro-times';

const EVENT_ID = '019a8f00-0000-7000-8000-000000000a01';
const CATEGORY_ID = '019a8f00-0000-7000-8000-000000000a02';
const DAY = '2099-03-13';
const REG_1 = '019a8f00-0000-7000-8000-000000000b01';
const REG_2 = '019a8f00-0000-7000-8000-000000000b02';
const URL = enduroGridUrl(EVENT_ID, CATEGORY_ID, DAY);

/** Espera curta REAL (o `settle` de events.testing trava com timers falsos; aqui o tempo do lote é injetado em 20 ms). */
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const BATCH_MS = 20;
const RETRY_MS = 30; // 1ª retentativa; a 2ª espera o dobro

function row(registrationId: string, raceNumber: string, patch: Partial<EnduroGridRowDto> = {}): EnduroGridRowDto {
  return {
    registrationId,
    raceNumber,
    fullName: `Piloto ${raceNumber}`,
    team: null,
    bike: 'KTM 300',
    times: {},
    startAt: null,
    controls: {},
    result: { position: null, totalMs: null, gapMs: null, status: 'INCOMPLETE', points: 0, chPenaltyMs: 0, controls: [] },
    ...patch,
  };
}

function grid(patch: Partial<EnduroGridDto> = {}): EnduroGridDto {
  return {
    eventCategoryId: CATEGORY_ID,
    categoryName: 'Enduro Pro',
    day: DAY,
    days: [DAY],
    specials: [
      { key: 'es_aaaaaaaa', name: 'ES1' },
      { key: 'es_bbbbbbbb', name: 'ES2' },
    ],
    controls: [],
    chPenalty: { latePerMinuteMs: 30_000, earlyPerMinuteMs: 30_000, toleranceMinutes: 0, maxLateMinutes: null },
    startGridGenerated: false,
    timeZone: 'America/Sao_Paulo',
    state: 'PENDING',
    frozen: false,
    officialResultId: null,
    rows: [
      row(REG_1, '27', {
        times: { es_aaaaaaaa: 250_000, es_bbbbbbbb: 260_000 },
        result: { position: 1, totalMs: 510_000, gapMs: 0, status: 'FINISHED', points: 25, chPenaltyMs: 0, controls: [] },
      }),
      row(REG_2, '14', { times: { es_aaaaaaaa: 255_000 } }),
    ],
    ...patch,
  };
}

describe('EnduroTimes (grade de tempos do enduro)', () => {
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

  async function setup(data: EnduroGridDto = grid(), role: Role = 'ORGANIZER') {
    TestBed.configureTestingModule({ providers: [provideRouter([]), provideTestHttp(), { provide: ENDURO_SAVE_DEBOUNCE_MS, useValue: BATCH_MS }, { provide: ENDURO_RETRY_DELAYS_MS, useValue: [RETRY_MS, RETRY_MS * 2] }] });
    http = TestBed.inject(HttpTestingController);
    await signInAs(role);
    const fixture = TestBed.createComponent(EnduroTimes);
    fixture.componentRef.setInput('eventId', EVENT_ID);
    fixture.componentRef.setInput('eventCategoryId', CATEGORY_ID);
    fixture.componentRef.setInput('day', DAY);
    fixture.detectChanges();
    await settle();
    TestBed.tick();
    http.expectOne(URL).flush(data);
    await settle();
    await fixture.whenStable();
    el = fixture.nativeElement as HTMLElement;
    return fixture;
  }

  const text = (node: Element) => node.textContent?.replace(/\s+/g, ' ').trim() ?? '';
  const group = (reg: 'first' | 'second', special: 1 | 2) => el.querySelectorAll('tbody tr')[reg === 'first' ? 0 : 1].querySelectorAll<HTMLElement>('[role="group"]')[special - 1];
  /** As três caixas (minutos, segundos, milésimos) de uma célula. */
  const boxes = (reg: 'first' | 'second', special: 1 | 2) => [...group(reg, special).querySelectorAll<HTMLInputElement>('input')];
  /** A primeira caixa (minutos): é onde o foco entra na célula. */
  const cell = (reg: 'first' | 'second', special: 1 | 2) => boxes(reg, special)[0];
  /** O tempo mostrado na célula como `m:ss.mmm` (vazio quando as três caixas estão vazias). */
  const shown = (reg: 'first' | 'second', special: 1 | 2) => {
    const [m, s, ms] = boxes(reg, special).map((b) => b.value);
    return m === '' && s === '' && ms === '' ? '' : `${m}:${s}.${ms}`;
  };
  const rowText = (n: number) => text(el.querySelectorAll('tbody tr')[n]);
  const labelled = (label: string) => [...el.querySelectorAll<HTMLElement>('button')].filter((b) => !b.closest('dialog')).find((b) => text(b).startsWith(label));

  /** Digita nas três caixas a partir de "m:ss.mmm" (ou "m:ss"; vazio limpa as três), sem sair da célula. */
  function fill(minBox: HTMLInputElement, value: string) {
    const parts = value === '' ? ['', '', ''] : value.split(/[:.,]/);
    const group = minBox.closest('[role="group"]')!;
    [...group.querySelectorAll<HTMLInputElement>('input')].forEach((box, i) => {
      box.focus();
      box.value = parts[i] ?? '';
      box.dispatchEvent(new Event('input', { bubbles: true }));
    });
  }
  /** Tira o foco do grupo (relatedTarget nulo = foi para fora das três caixas). */
  const leave = (box: HTMLInputElement, relatedTarget: Element | null = null) => box.dispatchEvent(new FocusEvent('focusout', { bubbles: true, relatedTarget }));

  async function type(minBox: HTMLInputElement, value: string, fixture: { whenStable(): Promise<unknown> }) {
    fill(minBox, value);
    leave(minBox);
    await fixture.whenStable();
  }

  afterEach(() => {
    TestBed.resetTestingModule();
  });

  it('mostra uma linha por piloto, uma coluna por especial e Total, Dif., Pos. e Pts da API', async () => {
    await setup();
    const heads = [...el.querySelectorAll('thead th')].map((th) => text(th));
    expect(heads).toEqual(['Nº', 'Piloto', 'ES1', 'ES2', 'Total', 'Dif.', 'Pos.', 'Pts']);
    expect(el.querySelectorAll('tbody tr')).toHaveLength(2);
    expect(shown('first', 1)).toBe('4:10.000');
    expect(shown('first', 2)).toBe('4:20.000');
    expect(rowText(0)).toContain('8:30.000'); // Total vindo da API, sem recalcular no front
    expect(rowText(0)).toContain('25');
  });

  it('mostra "Não completou" quando o piloto está incompleto', async () => {
    await setup();
    expect(rowText(1)).toContain('Não completou');
    expect(rowText(0)).not.toContain('Não completou');
  });

  it('digitar 4:12,3 e sair da célula envia timeMs 252300, em um lote depois da espera', async () => {
    const fixture = await setup();
    await type(cell('second', 2), '4:12,3', fixture);
    http.expectNone(`${URL}/times`); // ainda dentro da espera do lote
    expect(text(el.querySelectorAll('tbody tr')[1])).toContain('Salvando…');
    await wait(BATCH_MS * 3);
    const req = http.expectOne(`${URL}/times`);
    expect(req.request.body).toEqual({ times: [{ registrationId: REG_2, specialKey: 'es_bbbbbbbb', timeMs: 252_300 }] });
    req.flush(grid({ rows: [grid().rows[0], row(REG_2, '14', { times: { es_aaaaaaaa: 255_000, es_bbbbbbbb: 252_300 } })] }));
    await settle();
    await fixture.whenStable();
    expect(rowText(1)).toContain('Salvo');
    expect(shown('second', 2)).toBe('4:12.300');
  });

  it('agrupa as edições feitas dentro da espera em um único POST', async () => {
    const empty = grid({ rows: [row(REG_1, '27'), row(REG_2, '14')] });
    const fixture = await setup(empty);
    await type(cell('first', 1), '4:10.000', fixture);
    await type(cell('second', 1), '4:15', fixture); // sem milésimos: 4:15.000
    await wait(BATCH_MS * 3);
    const requests = http.match(`${URL}/times`);
    expect(requests).toHaveLength(1);
    expect(requests[0].request.body).toEqual({
      times: [
        { registrationId: REG_1, specialKey: 'es_aaaaaaaa', timeMs: 250_000 },
        { registrationId: REG_2, specialKey: 'es_aaaaaaaa', timeMs: 255_000 },
      ],
    });
    requests[0].flush(empty);
  });

  it('editar de volta ao valor salvo dentro da espera cancela o envio da célula', async () => {
    const empty = grid({ rows: [row(REG_1, '27'), row(REG_2, '14')] });
    const fixture = await setup(empty);
    await type(cell('first', 1), '4:10.000', fixture);
    await type(cell('first', 1), '', fixture); // volta ao valor salvo (vazio) antes do lote
    await wait(BATCH_MS * 3);
    http.expectNone(`${URL}/times`);
    expect(shown('first', 1)).toBe('');
  });

  it('fechar a tela com gravação em andamento ainda envia o que estava na fila', async () => {
    const empty = grid({ rows: [row(REG_1, '27'), row(REG_2, '14')] });
    const fixture = await setup(empty);
    await type(cell('first', 1), '4:10.000', fixture);
    await wait(BATCH_MS * 3);
    const first = http.expectOne(`${URL}/times`); // em andamento (sem resposta ainda)
    await type(cell('second', 1), '4:15.000', fixture);
    fixture.destroy();
    first.flush(empty);
    await wait(BATCH_MS * 3);
    const second = http.expectOne(`${URL}/times`);
    expect(second.request.body).toEqual({ times: [{ registrationId: REG_2, specialKey: 'es_aaaaaaaa', timeMs: 255_000 }] });
    second.flush(empty);
  });

  it('valor inválido marca a célula com a mensagem do parser e não envia', async () => {
    const fixture = await setup();
    await type(cell('second', 2), '4:75.000', fixture);
    await wait(BATCH_MS * 3);
    http.expectNone(`${URL}/times`);
    expect(rowText(1)).toContain('Use o formato m:ss.mmm');
    expect(cell('second', 2).getAttribute('aria-invalid')).toBe('true');
  });

  it('Enter vai para a próxima célula, depois para a primeira da próxima linha', async () => {
    await setup();
    const enter = (input: HTMLInputElement) => input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    cell('first', 1).focus();
    enter(cell('first', 1));
    expect(document.activeElement).toBe(cell('first', 2));
    enter(cell('first', 2));
    expect(document.activeElement).toBe(cell('second', 1));
  });

  describe('campos de minutos, segundos e milésimos', () => {
    const OFFICIAL_ID = '019a8f00-0000-7000-8000-000000000c01';
    const input = (box: HTMLInputElement, value: string) => {
      box.focus();
      box.value = value;
      box.dispatchEvent(new Event('input', { bubbles: true }));
    };

    it('cada célula tem três caixas com rótulo próprio dentro de um grupo', async () => {
      await setup();
      expect(group('first', 1).getAttribute('aria-label')).toBe('ES1 do nº 27');
      expect(boxes('first', 1).map((b) => b.getAttribute('aria-label'))).toEqual(['ES1 do nº 27, minutos', 'ES1 do nº 27, segundos', 'ES1 do nº 27, milésimos']);
    });

    it('aceita só dígitos e respeita o tamanho de cada caixa', async () => {
      await setup();
      const [min, sec, ms] = boxes('second', 2);
      input(min, 'a4b:');
      expect(min.value).toBe('4');
      input(min, '12345');
      expect(min.value).toBe('1234');
      input(sec, '1x');
      expect(sec.value).toBe('1');
      input(ms, '3,0');
      expect(ms.value).toBe('30');
    });

    it('2 dígitos nos segundos pulam para os milésimos, e 3 nos milésimos para a próxima célula', async () => {
      await setup();
      const [, sec, ms] = boxes('first', 2);
      input(sec, '12');
      expect(document.activeElement).toBe(ms);
      input(ms, '300');
      expect(document.activeElement).toBe(cell('second', 1)); // ES2 é a última do piloto: vai para a ES1 do seguinte
      input(boxes('first', 1)[2], '300');
      expect(document.activeElement).toBe(cell('first', 2));
    });

    it('caixa vazia vale zero e milésimos com menos de 3 dígitos completam à direita', async () => {
      const empty = grid({ rows: [row(REG_1, '27'), row(REG_2, '14')] });
      const fixture = await setup(empty);
      const [min, sec, ms] = boxes('first', 1);
      input(min, '4');
      input(sec, '05');
      input(ms, '3');
      leave(ms);
      await fixture.whenStable();
      expect(shown('first', 1)).toBe('4:05.300'); // ao sair, os milésimos aparecem com 3 dígitos
      const [min2, sec2] = boxes('second', 1);
      input(min2, '');
      input(sec2, '45'); // minutos e milésimos vazios = 0 e 000
      leave(sec2);
      await wait(BATCH_MS * 3);
      const req = http.expectOne(`${URL}/times`);
      expect(req.request.body).toEqual({
        times: [
          { registrationId: REG_1, specialKey: 'es_aaaaaaaa', timeMs: 245_300 },
          { registrationId: REG_2, specialKey: 'es_aaaaaaaa', timeMs: 45_000 },
        ],
      });
      req.flush(empty);
    });

    it('segundos com um dígito completam à esquerda: 4 : 5 . 3 grava 4:05.300 e mostra 05 ao sair', async () => {
      const empty = grid({ rows: [row(REG_1, '27'), row(REG_2, '14')] });
      const fixture = await setup(empty);
      const [min, sec, ms] = boxes('first', 1);
      input(min, '4');
      input(sec, '5');
      input(ms, '3');
      leave(ms);
      await fixture.whenStable();
      expect(shown('first', 1)).toBe('4:05.300');
      await wait(BATCH_MS * 3);
      const req = http.expectOne(`${URL}/times`);
      expect(req.request.body).toEqual({ times: [{ registrationId: REG_1, specialKey: 'es_aaaaaaaa', timeMs: 245_300 }] });
      req.flush(empty);
    });

    const paste = (box: HTMLInputElement, text: string) => {
      const event = new Event('paste', { bubbles: true, cancelable: true });
      Object.defineProperty(event, 'clipboardData', { value: { getData: () => text } });
      box.dispatchEvent(event);
      return event;
    };

    it('colar um tempo completo espalha nas três caixas e grava o tempo certo', async () => {
      const empty = grid({ rows: [row(REG_1, '27'), row(REG_2, '14')] });
      const fixture = await setup(empty);
      const [min] = boxes('first', 1);
      min.focus();
      expect(paste(min, '4:05.300').defaultPrevented).toBe(true);
      await fixture.whenStable();
      expect(boxes('first', 1).map((b) => b.value)).toEqual(['4', '05', '300']);
      leave(min);
      await wait(BATCH_MS * 3);
      const req = http.expectOne(`${URL}/times`);
      expect(req.request.body).toEqual({ times: [{ registrationId: REG_1, specialKey: 'es_aaaaaaaa', timeMs: 245_300 }] });
      req.flush(empty);
    });

    it('colar um tempo inválido mostra o erro do parser e não muda as caixas', async () => {
      const empty = grid({ rows: [row(REG_1, '27'), row(REG_2, '14')] });
      const fixture = await setup(empty);
      const [min] = boxes('first', 1);
      input(min, '7');
      paste(min, '4:75.000');
      await fixture.whenStable();
      expect(rowText(0)).toContain('Use o formato m:ss.mmm');
      expect(boxes('first', 1).map((b) => b.value)).toEqual(['7', '', '']);
      await wait(BATCH_MS * 3);
      http.expectNone(`${URL}/times`);
    });

    it('colar só dígitos segue o filtro normal (sem cancelar a colagem)', async () => {
      await setup();
      expect(paste(boxes('second', 2)[0], '123').defaultPrevented).toBe(false);
    });

    it('o foco que entra numa caixa pelo auto-avanço seleciona o conteúdo', async () => {
      await setup();
      const [, sec, ms] = boxes('first', 1); // 4:10.000 salvo
      input(sec, '12');
      expect(document.activeElement).toBe(ms);
      expect([ms.selectionStart, ms.selectionEnd]).toEqual([0, 3]);
    });

    it('em dia oficial, colar um tempo não muda as caixas nem enfileira nada', async () => {
      const fixture = await setup(grid({ state: 'OFFICIAL', officialResultId: OFFICIAL_ID }));
      const [min] = boxes('first', 1);
      expect(paste(min, '4:05.300').defaultPrevented).toBe(true);
      leave(min);
      await fixture.whenStable();
      expect(boxes('first', 1).map((b) => b.value)).toEqual(['4', '10', '000']);
      await wait(BATCH_MS * 3);
      http.expectNone(`${URL}/times`);
    });

    it('segundos a partir de 60 dão o erro do formato na célula e não enviam', async () => {
      const fixture = await setup();
      await type(cell('second', 2), '4:60.000', fixture);
      await wait(BATCH_MS * 3);
      http.expectNone(`${URL}/times`);
      expect(rowText(1)).toContain('Use o formato m:ss.mmm');
      expect(boxes('second', 2).every((b) => b.getAttribute('aria-invalid') === 'true')).toBe(true);
    });

    it('só grava quando o foco sai do grupo, não ao passar de uma caixa para outra', async () => {
      const empty = grid({ rows: [row(REG_1, '27'), row(REG_2, '14')] });
      const fixture = await setup(empty);
      const [min, sec] = boxes('first', 1);
      input(min, '4');
      leave(min, sec); // foi para a caixa ao lado, dentro do grupo
      input(sec, '10');
      leave(sec, boxes('first', 1)[2]);
      await fixture.whenStable();
      expect(rowText(0)).not.toContain('Salvando…');
      await wait(BATCH_MS * 3);
      http.expectNone(`${URL}/times`);
      leave(sec, cell('first', 2)); // agora saiu do grupo
      await fixture.whenStable();
      expect(rowText(0)).toContain('Salvando…');
      await wait(BATCH_MS * 3);
      const req = http.expectOne(`${URL}/times`);
      expect(req.request.body).toEqual({ times: [{ registrationId: REG_1, specialKey: 'es_aaaaaaaa', timeMs: 250_000 }] });
      req.flush(empty);
    });

    it('tempo salvo de 1 h ou mais aparece distribuído em minutos, segundos e milésimos', async () => {
      await setup(grid({ rows: [row(REG_1, '27', { times: { es_aaaaaaaa: 3_725_300 } }), row(REG_2, '14')] }));
      expect(boxes('first', 1).map((b) => b.value)).toEqual(['62', '05', '300']);
      expect(boxes('second', 1).map((b) => b.value)).toEqual(['', '', '']);
    });

    it('digitar 62 minutos grava 1 h 02 min 05,300 s', async () => {
      const empty = grid({ rows: [row(REG_1, '27'), row(REG_2, '14')] });
      const fixture = await setup(empty);
      await type(cell('first', 1), '62:05.300', fixture);
      await wait(BATCH_MS * 3);
      const req = http.expectOne(`${URL}/times`);
      expect(req.request.body).toEqual({ times: [{ registrationId: REG_1, specialKey: 'es_aaaaaaaa', timeMs: 3_725_300 }] });
      req.flush(empty);
    });

    it('em dia oficial as três caixas ficam somente leitura', async () => {
      await setup(grid({ state: 'OFFICIAL', officialResultId: OFFICIAL_ID }));
      expect(boxes('first', 1).every((b) => b.readOnly)).toBe(true);
    });
  });

  describe('baixar o resultado oficial na grade', () => {
    const OFFICIAL_ID = '019a8f00-0000-7000-8000-000000000c01';
    const official = () => grid({ state: 'OFFICIAL', officialResultId: OFFICIAL_ID });

    it('o organizador baixa o PDF e a planilha do resultado oficial', async () => {
      await setup(official());
      const download = vi.spyOn(TestBed.inject(ResultsApi), 'downloadOfficial').mockResolvedValue(undefined);
      labelled('Baixar PDF')!.click();
      await wait(0);
      labelled('Baixar planilha')!.click();
      expect(download).toHaveBeenNthCalledWith(1, EVENT_ID, OFFICIAL_ID, 'pdf');
      expect(download).toHaveBeenNthCalledWith(2, EVENT_ID, OFFICIAL_ID, 'xlsx');
    });

    it('os dois botões ficam desabilitados enquanto um download está em andamento', async () => {
      const fixture = await setup(official());
      let finish!: () => void;
      const download = vi.spyOn(TestBed.inject(ResultsApi), 'downloadOfficial').mockReturnValue(new Promise<void>((resolve) => (finish = resolve)));
      labelled('Baixar PDF')!.click();
      await fixture.whenStable();
      expect((labelled('Baixar PDF') as HTMLButtonElement).disabled).toBe(true);
      expect((labelled('Baixar planilha') as HTMLButtonElement).disabled).toBe(true);
      labelled('Baixar planilha')!.click();
      expect(download).toHaveBeenCalledTimes(1);
      finish();
      await wait(0);
      await fixture.whenStable();
      expect((labelled('Baixar PDF') as HTMLButtonElement).disabled).toBe(false);
    });

    it('a secretaria não vê os botões', async () => {
      await setup(official(), 'SECRETARY');
      expect(labelled('Baixar PDF')).toBeUndefined();
      expect(labelled('Baixar planilha')).toBeUndefined();
    });

    it('sem resultado oficial os botões não aparecem', async () => {
      await setup();
      expect(labelled('Baixar PDF')).toBeUndefined();
    });

    it('logo depois de oficializar, a grade recarrega e passa a mostrar os botões', async () => {
      const fixture = await setup(grid({ state: 'READY' }));
      expect(labelled('Baixar PDF')).toBeUndefined();
      const officializing = TestBed.inject(ResultsApi);
      vi.spyOn(officializing, 'officialize').mockResolvedValue({ id: OFFICIAL_ID, revision: 1 } as never);
      await (fixture.componentInstance as unknown as { officialize(): Promise<void> }).officialize();
      TestBed.tick();
      http.expectOne(URL).flush(official());
      await settle();
      await fixture.whenStable();
      expect(labelled('Baixar PDF')).toBeDefined();
    });
  });

  describe('correção de tempo já salvo', () => {
    it('alterar uma célula com valor abre o diálogo de motivo; cancelar devolve o valor antigo', async () => {
      const fixture = await setup();
      await type(cell('first', 1), '4:11.000', fixture);
      const dialog = el.querySelector('dialog')!;
      expect(dialog.open).toBe(true);
      expect(text(dialog)).toContain('Nº 27');
      const cancel = [...dialog.querySelectorAll('button')].find((b) => text(b) === 'Cancelar')!;
      cancel.click();
      await fixture.whenStable();
      expect(shown('first', 1)).toBe('4:10.000');
      await wait(BATCH_MS * 3);
      http.expectNone(`${URL}/times`);
    });

    it('apagar o conteúdo também pede motivo e envia timeMs nulo com o motivo', async () => {
      const fixture = await setup();
      await type(cell('first', 1), '', fixture);
      const dialog = el.querySelector('dialog')!;
      expect(dialog.open).toBe(true);
      const reason = dialog.querySelector('textarea')!;
      reason.value = 'Tempo lançado no piloto errado';
      reason.dispatchEvent(new Event('input', { bubbles: true }));
      await fixture.whenStable();
      dialog.querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
      await fixture.whenStable();
      await wait(BATCH_MS * 3);
      const req = http.expectOne(`${URL}/times`);
      expect(req.request.body).toEqual({ times: [{ registrationId: REG_1, specialKey: 'es_aaaaaaaa', timeMs: null, reason: 'Tempo lançado no piloto errado' }] });
      req.flush(grid());
    });
  });

  it('erro da API na célula mostra a mensagem dela e não perde o que foi digitado', async () => {
    const fixture = await setup();
    await type(cell('second', 2), '4:12.300', fixture);
    await wait(BATCH_MS * 3);
    http
      .expectOne(`${URL}/times`)
      .flush({ code: 'VALIDATION', message: 'Dados inválidos.', details: [{ field: 'times.0.specialKey', message: 'Especial não existe nas regras atuais da categoria.' }] }, { status: 400, statusText: 'Bad Request' });
    await settle();
    TestBed.tick();
    http.expectOne(URL).flush(grid()); // a grade é recarregada depois de uma falha
    await settle();
    await fixture.whenStable();
    expect(rowText(1)).toContain('Especial não existe nas regras atuais da categoria.');
    expect(shown('second', 2)).toBe('4:12.300');
  });

  describe('dia oficial', () => {
    it('fica só leitura, avisa para reabrir e mostra Reabrir ao organizador', async () => {
      await setup(grid({ state: 'OFFICIAL', officialResultId: '019a8f00-0000-7000-8000-000000000c01' }));
      expect(text(el)).toContain('Reabra o resultado para corrigir.');
      expect(cell('first', 1).readOnly).toBe(true);
      expect(labelled('Reabrir')).toBeDefined();
      expect(labelled('Oficializar')).toBeUndefined();
    });

    it('a secretaria vê o aviso, mas não o botão Reabrir', async () => {
      await setup(grid({ state: 'OFFICIAL', officialResultId: '019a8f00-0000-7000-8000-000000000c01' }), 'SECRETARY');
      expect(text(el)).toContain('Reabra o resultado para corrigir.');
      expect(labelled('Reabrir')).toBeUndefined();
    });
  });

  it('só mostra o seletor de dia quando há mais de um dia', async () => {
    await setup();
    expect(el.querySelector('[role="tablist"]')).toBeNull();
    TestBed.resetTestingModule();
    await setup(grid({ days: [DAY, '2099-03-14'] }));
    expect(el.querySelector('[role="tablist"][aria-label="Dias da prova"]')).not.toBeNull();
  });

  it('só o organizador oficializa, e só quando o dia está pronto', async () => {
    await setup(grid({ state: 'READY' }));
    expect(labelled('Oficializar')).toBeDefined();
    TestBed.resetTestingModule();
    await setup(grid({ state: 'READY' }), 'SECRETARY');
    expect(labelled('Oficializar')).toBeUndefined();
  });

  describe('lote que volta com a célula já editada de novo', () => {
    it('sucesso: não troca o que a pessoa está digitando pelo valor salvo', async () => {
      const empty = grid({ rows: [row(REG_1, '27'), row(REG_2, '14')] });
      const fixture = await setup(empty);
      await type(cell('first', 1), '4:10.000', fixture);
      await wait(BATCH_MS * 3);
      const first = http.expectOne(`${URL}/times`); // em voo
      const input = cell('first', 1);
      fill(input, '4:11'); // digitando de novo (ainda sem sair da célula)
      await fixture.whenStable();
      first.flush(grid({ rows: [row(REG_1, '27', { times: { es_aaaaaaaa: 250_000 } }), row(REG_2, '14')] }));
      await settle();
      await fixture.whenStable();
      expect(shown('first', 1)).toBe('4:11.');
      leave(input); // sair da célula ainda trata o valor novo: agora é correção do 4:10.000 salvo
      await fixture.whenStable();
      const dialog = el.querySelector('dialog')!;
      expect(dialog.open).toBe(true);
      const reason = dialog.querySelector('textarea')!;
      reason.value = 'Digitei o tempo errado';
      reason.dispatchEvent(new Event('input', { bubbles: true }));
      await fixture.whenStable();
      dialog.querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
      await fixture.whenStable();
      await wait(BATCH_MS * 3);
      const second = http.expectOne(`${URL}/times`);
      expect(second.request.body).toEqual({ times: [{ registrationId: REG_1, specialKey: 'es_aaaaaaaa', timeMs: 251_000, reason: 'Digitei o tempo errado' }] });
      second.flush(empty);
    });

    it('erro em outra célula: não devolve à fila o valor antigo por cima do novo', async () => {
      const empty = grid({ rows: [row(REG_1, '27'), row(REG_2, '14')] });
      const fixture = await setup(empty);
      await type(cell('first', 1), '4:10.000', fixture);
      await type(cell('second', 1), '4:15.000', fixture);
      await wait(BATCH_MS * 3);
      const first = http.expectOne(`${URL}/times`); // em voo, com as duas células
      expect(first.request.body.times).toHaveLength(2);
      await type(cell('first', 1), '4:11.000', fixture); // reedita a 1ª enquanto o lote não voltou
      first.flush(
        { code: 'VALIDATION', message: 'Dados inválidos.', details: [{ field: 'times.1.specialKey', message: 'Especial não existe nas regras atuais da categoria.' }] },
        { status: 400, statusText: 'Bad Request' },
      );
      await settle();
      TestBed.tick();
      http.match(URL).forEach((r) => r.flush(empty));
      await settle();
      await fixture.whenStable();
      await wait(BATCH_MS * 3);
      const second = http.expectOne(`${URL}/times`);
      expect(second.request.body).toEqual({ times: [{ registrationId: REG_1, specialKey: 'es_aaaaaaaa', timeMs: 251_000 }] });
      second.flush(empty);
    });
  });

  describe('falha passageira', () => {
    const network = (req: { error(e: ProgressEvent): void }) => req.error(new ProgressEvent('error'));

    it('sem rede ou 5xx: reenvia sozinho o mesmo lote com espera crescente, sem recarregar a grade, e conclui', async () => {
      const fixture = await setup();
      await type(cell('second', 2), '4:12.300', fixture);
      await wait(BATCH_MS * 3);
      const body = { times: [{ registrationId: REG_2, specialKey: 'es_bbbbbbbb', timeMs: 252_300 }] };
      network(http.expectOne(`${URL}/times`));
      await settle();
      await fixture.whenStable();
      expect(rowText(1)).toContain('Tentando de novo');
      http.expectNone(`${URL}/times`); // ainda dentro da espera
      await wait(RETRY_MS * 2);
      const second = http.expectOne(`${URL}/times`);
      expect(second.request.body).toEqual(body);
      second.flush({ code: 'INTERNAL', message: 'x' }, { status: 503, statusText: 'Service Unavailable' });
      await settle();
      await wait(RETRY_MS * 3);
      const third = http.expectOne(`${URL}/times`);
      expect(third.request.body).toEqual(body);
      third.flush(grid({ rows: [grid().rows[0], row(REG_2, '14', { times: { es_aaaaaaaa: 255_000, es_bbbbbbbb: 252_300 } })] }));
      await settle();
      await fixture.whenStable();
      expect(rowText(1)).toContain('Salvo');
      http.expectNone(URL); // nenhuma recarga da grade no caminho
    });

    it('erro 4xx não é repetido: mostra a mensagem e não reenvia', async () => {
      const fixture = await setup();
      await type(cell('second', 2), '4:12.300', fixture);
      await wait(BATCH_MS * 3);
      http.expectOne(`${URL}/times`).flush({ code: 'RESULT_OFFICIAL', message: 'Este resultado está oficializado. Reabra para corrigir.' }, { status: 409, statusText: 'Conflict' });
      await settle();
      TestBed.tick();
      http.match(URL).forEach((r) => r.flush(grid()));
      await wait(RETRY_MS * 4);
      http.expectNone(`${URL}/times`);
    });

    it('depois de destruir a tela não agenda retentativa', async () => {
      const fixture = await setup();
      await type(cell('second', 2), '4:12.300', fixture);
      await wait(BATCH_MS * 3);
      const req = http.expectOne(`${URL}/times`);
      fixture.destroy();
      network(req);
      await wait(RETRY_MS * 4);
      http.expectNone(`${URL}/times`);
    });
  });

  it('Oficializar fica desabilitado enquanto há tempo na fila ou em voo, e libera depois de salvar', async () => {
    const ready = grid({ state: 'READY', rows: [row(REG_1, '27'), row(REG_2, '14')] });
    const fixture = await setup(ready);
    const button = () => labelled('Oficializar') as HTMLButtonElement;
    expect(button().disabled).toBe(false);
    await type(cell('first', 1), '4:10.000', fixture);
    expect(button().disabled).toBe(true);
    expect(text(el)).toContain('Aguarde: salvando os tempos');
    await wait(BATCH_MS * 3);
    const req = http.expectOne(`${URL}/times`);
    await fixture.whenStable();
    expect(button().disabled).toBe(true); // em voo
    req.flush(grid({ state: 'READY', rows: [row(REG_1, '27', { times: { es_aaaaaaaa: 250_000 } }), row(REG_2, '14')] }));
    await settle();
    await fixture.whenStable();
    expect(button().disabled).toBe(false);
  });

  it('erro 409 de resultado oficial recarrega a grade', async () => {
    const fixture = await setup();
    await type(cell('second', 2), '4:12.300', fixture);
    await wait(BATCH_MS * 3);
    http.expectOne(`${URL}/times`).flush({ code: 'RESULT_OFFICIAL', message: 'Este resultado está oficializado. Reabra para corrigir.' }, { status: 409, statusText: 'Conflict' });
    await settle();
    TestBed.tick();
    http.expectOne(URL).flush(grid({ state: 'OFFICIAL', officialResultId: '019a8f00-0000-7000-8000-000000000c01' }));
    await settle();
    await fixture.whenStable();
    expect(text(el)).toContain('Reabra o resultado para corrigir.');
  });

  describe('CH (controle de horário)', () => {
    const CH1 = 'ch_aaaaaaaa';
    const CH2 = 'ch_bbbbbbbb';
    const START = '2099-03-13T12:00:00.000Z'; // 09:00 em America/Sao_Paulo

    /** Grade com dois CH: o nº 27 largou às 09:00 e passou no CH1 às 09:32 (+2 min, +1:00); o nº 14 está fora do grid. */
    function chGrid(patch: Partial<EnduroGridDto> = {}): EnduroGridDto {
      return grid({
        controls: [
          { key: CH1, name: 'CH1', idealOffsetMinutes: 30 },
          { key: CH2, name: 'CH2', idealOffsetMinutes: 90 },
        ],
        startGridGenerated: true,
        rows: [
          row(REG_1, '27', {
            times: { es_aaaaaaaa: 250_000, es_bbbbbbbb: 260_000 },
            startAt: START,
            controls: { [CH1]: 572 },
            result: { position: 1, totalMs: 570_000, gapMs: 0, status: 'FINISHED', points: 25, chPenaltyMs: 60_000, controls: [{ passage: 572, deviation: 2, penaltyMs: 60_000 }, null] },
          }),
          row(REG_2, '14', { times: { es_aaaaaaaa: 255_000 } }),
        ],
        ...patch,
      });
    }

    const rows = () => el.querySelectorAll('tbody tr');
    /** As duas caixas (hora, minuto) do CH `n` na linha `r` (as células de CH vêm depois das duas especiais). */
    const clock = (r: number, n: 1 | 2) => [...rows()[r].querySelectorAll<HTMLElement>('[role="group"]')[1 + n].querySelectorAll<HTMLInputElement>('input')];
    const cells = (r: number) => [...rows()[r].querySelectorAll('td')].map((td) => text(td));
    const input = (box: HTMLInputElement, value: string) => {
      box.focus();
      box.value = value;
      box.dispatchEvent(new Event('input', { bubbles: true }));
    };
    const paste = (box: HTMLInputElement, value: string) => {
      const event = new Event('paste', { bubbles: true, cancelable: true });
      Object.defineProperty(event, 'clipboardData', { value: { getData: () => value } });
      box.dispatchEvent(event);
      return event;
    };

    it('mostra Largada, uma coluna por CH com o ideal, Penal. CH antes do Total e o desvio vindo da API', async () => {
      await setup(chGrid());
      const heads = [...el.querySelectorAll('thead th')].map((th) => text(th));
      expect(heads).toEqual(['Nº', 'Piloto', 'Largada', 'ES1', 'ES2', 'CH1 ideal +0:30', 'CH2 ideal +1:30', 'Penal. CH', 'Total', 'Dif.', 'Pos.', 'Pts']);
      expect(cells(0)[2]).toBe('09:00'); // fuso do evento
      expect(clock(0, 1).map((b) => b.value)).toEqual(['09', '32']);
      expect(cells(0)[5]).toContain('+2 min');
      expect(cells(0)[7]).toBe('+1:00');
      expect(clock(0, 1).map((b) => b.getAttribute('aria-label'))).toEqual(['CH1 do nº 27, hora', 'CH1 do nº 27, minuto']);
    });

    it('Largada aparece no fuso do evento (Manaus, UTC-4)', async () => {
      await setup(chGrid({ timeZone: 'America/Manaus' }));
      expect(cells(0)[2]).toBe('08:00'); // 12:00 UTC
    });

    it('Enter na hora vai para o minuto do mesmo CH; no minuto, para a próxima célula', async () => {
      await setup(chGrid());
      const enter = (box: HTMLInputElement) => box.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
      const [hh, mm] = clock(0, 1);
      hh.focus();
      enter(hh);
      expect(document.activeElement).toBe(mm);
      enter(mm);
      expect(document.activeElement).toBe(clock(0, 2)[0]);
    });

    it('desvio: adiantamento e no horário; Penal. CH vazia quando zero', async () => {
      const base = chGrid().rows[0];
      await setup(
        chGrid({
          rows: [
            { ...base, controls: { [CH1]: 569, [CH2]: 630 }, result: { ...base.result, chPenaltyMs: 0, controls: [{ passage: 569, deviation: -1, penaltyMs: 0 }, { passage: 630, deviation: 0, penaltyMs: 0 }] } },
          ],
        }),
      );
      expect(cells(0)[5]).toContain('−1 min');
      expect(cells(0)[6]).toContain('no horário');
      expect(cells(0)[7]).toBe('');
    });

    it('digitar hora e minuto grava timeMs = minuto do dia × 60000, pulando hora → minuto → próxima célula', async () => {
      const fixture = await setup(chGrid());
      const [hh, mm] = clock(0, 2);
      input(hh, '1a0');
      expect(hh.value).toBe('10');
      expect(document.activeElement).toBe(mm);
      input(mm, '05');
      // A próxima célula seria o CH do nº 14, mas ele está fora do grid: o foco pula para a ES1 dele.
      expect(document.activeElement).toBe(cell('second', 1));
      leave(mm);
      await fixture.whenStable();
      await wait(BATCH_MS * 3);
      const req = http.expectOne(`${URL}/times`);
      expect(req.request.body).toEqual({ times: [{ registrationId: REG_1, specialKey: CH2, timeMs: 605 * 60_000 }] });
      req.flush(chGrid());
    });

    it('colar 09:47 preenche as duas caixas e grava o horário', async () => {
      const fixture = await setup(chGrid());
      const [hh] = clock(0, 2);
      hh.focus();
      expect(paste(hh, '09:47').defaultPrevented).toBe(true);
      await fixture.whenStable();
      expect(clock(0, 2).map((b) => b.value)).toEqual(['09', '47']);
      leave(hh);
      await wait(BATCH_MS * 3);
      const req = http.expectOne(`${URL}/times`);
      expect(req.request.body).toEqual({ times: [{ registrationId: REG_1, specialKey: CH2, timeMs: 587 * 60_000 }] });
      req.flush(chGrid());
    });

    it('hora inválida mostra erro na célula e não envia', async () => {
      const fixture = await setup(chGrid());
      const [hh, mm] = clock(0, 2);
      input(hh, '25');
      input(mm, '00');
      leave(mm);
      await fixture.whenStable();
      await wait(BATCH_MS * 3);
      http.expectNone(`${URL}/times`);
      expect(cells(0)[6]).toContain('Hora inválida: use de 00 a 23.');
      expect(hh.getAttribute('aria-invalid')).toBe('true');
    });

    it('corrigir um CH já lançado pede motivo com o antes e o depois em hh:mm', async () => {
      const fixture = await setup(chGrid());
      const [hh, mm] = clock(0, 1);
      input(hh, '09');
      input(mm, '35');
      leave(mm);
      await fixture.whenStable();
      const dialog = el.querySelector('dialog')!;
      expect(dialog.open).toBe(true);
      expect(text(dialog)).toContain('CH1: 09:32 → 09:35');
    });

    it('sem grid de largada: CH desabilitados e aviso com link para o grid do dia', async () => {
      await setup(chGrid({ startGridGenerated: false, rows: [row(REG_1, '27'), row(REG_2, '14')] }));
      expect(text(el)).toContain('Gere o grid de largada para lançar os CH.');
      const link = [...el.querySelectorAll('a')].find((a) => text(a) === 'Ir para o grid de largada')!;
      expect(link.getAttribute('href')).toBe(`/painel/eventos/${EVENT_ID}/enduro/${CATEGORY_ID}/${DAY}/grid`);
      expect([...clock(0, 1), ...clock(1, 2)].every((b) => b.disabled)).toBe(true);
      expect(cell('first', 1).disabled).toBe(false); // especiais continuam liberadas
    });

    it('piloto fora do grid: CH dele desabilitados com "Fora do grid"', async () => {
      await setup(chGrid());
      expect(clock(1, 1).every((b) => b.disabled)).toBe(true);
      expect(cells(1)[5]).toContain('Fora do grid');
      expect(cells(1)[2]).toBe('-');
      expect(clock(0, 1).some((b) => b.disabled)).toBe(false);
      expect(text(el)).not.toContain('Gere o grid de largada');
    });

    it('OUT_OF_TIME mostra "Fora do tempo máximo" na posição', async () => {
      const base = chGrid().rows[0];
      await setup(chGrid({ rows: [{ ...base, result: { ...base.result, position: null, totalMs: null, gapMs: null, status: 'OUT_OF_TIME', points: 0 } }] }));
      expect(cells(0)[10]).toBe('Fora do tempo máximo');
      expect(cells(0)[8]).toBe('-');
    });

    it('409 ENDURO_NOT_IN_GRID fica como erro na célula e não é repetido', async () => {
      const fixture = await setup(chGrid());
      const [hh, mm] = clock(0, 2);
      input(hh, '10');
      input(mm, '05');
      leave(mm);
      await fixture.whenStable();
      await wait(BATCH_MS * 3);
      const message = 'Este piloto não está no grid de largada do dia.';
      http
        .expectOne(`${URL}/times`)
        .flush({ code: 'ENDURO_NOT_IN_GRID', message, details: [{ field: 'times.0.registrationId', message }] }, { status: 409, statusText: 'Conflict' });
      await settle();
      TestBed.tick();
      http.match(URL).forEach((r) => r.flush(chGrid()));
      await settle();
      await fixture.whenStable();
      expect(cells(0)[6]).toContain(message);
      await wait(RETRY_MS * 4);
      http.expectNone(`${URL}/times`);
    });

    it('409 ENDURO_GRID_REQUIRED marca só os CH do lote; a especial do mesmo lote é reenviada', async () => {
      const fixture = await setup(chGrid());
      await type(cell('second', 2), '4:12.300', fixture);
      const [hh, mm] = clock(0, 2);
      input(hh, '10');
      input(mm, '05');
      leave(mm);
      await fixture.whenStable();
      await wait(BATCH_MS * 3);
      const first = http.expectOne(`${URL}/times`);
      expect(first.request.body.times).toHaveLength(2);
      first.flush({ code: 'ENDURO_GRID_REQUIRED', message: 'Gere o grid de largada antes de lançar os CH.' }, { status: 409, statusText: 'Conflict' });
      await settle();
      TestBed.tick();
      http.match(URL).forEach((r) => r.flush(chGrid()));
      await settle();
      await fixture.whenStable();
      expect(cells(0)[6]).toContain('Gere o grid de largada antes de lançar os CH.');
      await wait(BATCH_MS * 3);
      const second = http.expectOne(`${URL}/times`);
      expect(second.request.body).toEqual({ times: [{ registrationId: REG_2, specialKey: 'es_bbbbbbbb', timeMs: 252_300 }] });
      second.flush(chGrid());
      await wait(RETRY_MS * 4);
      http.expectNone(`${URL}/times`);
    });

    it('sem CH nas regras: sem Largada, sem Penal. CH e sem aviso de grid', async () => {
      await setup(grid({ startGridGenerated: false }));
      expect(text(el.querySelector('thead')!)).not.toContain('Largada');
      expect(text(el.querySelector('thead')!)).not.toContain('Penal. CH');
      expect(text(el)).not.toContain('Gere o grid de largada');
      expect(text(el)).not.toContain('Nos CH');
    });
  });
});
