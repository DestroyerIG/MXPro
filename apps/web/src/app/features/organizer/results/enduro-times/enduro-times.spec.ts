import { HttpTestingController } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import type { EnduroGridDto, EnduroGridRowDto, Role } from '@mxpro/shared';
import { provideTestHttp, signInAs } from '../../../../core/auth/session.testing';
import { settle } from '../../events/events.testing';
import { enduroGridUrl } from '../results-api';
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
    result: { position: null, totalMs: null, gapMs: null, status: 'INCOMPLETE', points: 0 },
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
    state: 'PENDING',
    frozen: false,
    officialResultId: null,
    rows: [
      row(REG_1, '27', {
        times: { es_aaaaaaaa: 250_000, es_bbbbbbbb: 260_000 },
        result: { position: 1, totalMs: 510_000, gapMs: 0, status: 'FINISHED', points: 25 },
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
  const cell = (reg: 'first' | 'second', special: 1 | 2) => el.querySelectorAll<HTMLInputElement>('tbody tr')[reg === 'first' ? 0 : 1].querySelectorAll<HTMLInputElement>('input')[special - 1];
  const rowText = (n: number) => text(el.querySelectorAll('tbody tr')[n]);
  const labelled = (label: string) => [...el.querySelectorAll<HTMLElement>('button')].filter((b) => !b.closest('dialog')).find((b) => text(b).startsWith(label));

  async function type(input: HTMLInputElement, value: string, fixture: { whenStable(): Promise<unknown> }) {
    input.focus();
    input.value = value;
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new Event('blur'));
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
    expect(cell('first', 1).value).toBe('4:10.000');
    expect(cell('first', 2).value).toBe('4:20.000');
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
    expect(cell('second', 2).value).toBe('4:12.300');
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
    expect(cell('first', 1).value).toBe('');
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
    await type(cell('second', 2), 'abc', fixture);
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
      expect(cell('first', 1).value).toBe('4:10.000');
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
    expect(cell('second', 2).value).toBe('4:12.300');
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
      input.value = '4:11.000'; // digitando de novo (ainda sem sair da célula)
      input.dispatchEvent(new Event('input', { bubbles: true }));
      await fixture.whenStable();
      first.flush(grid({ rows: [row(REG_1, '27', { times: { es_aaaaaaaa: 250_000 } }), row(REG_2, '14')] }));
      await settle();
      await fixture.whenStable();
      expect(cell('first', 1).value).toBe('4:11.000');
      input.dispatchEvent(new Event('blur')); // sair da célula ainda trata o valor novo: agora é correção do 4:10.000 salvo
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
});
