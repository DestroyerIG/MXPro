import { HttpTestingController } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import type { EventDto, Role, StaffRegistrationDto } from '@mxpro/shared';
import { ToastService } from '../../../shared/ui/toast/toast.service';
import { provideTestHttp, signInAs } from '../../../core/auth/session.testing';
import { EVENTS_URL, eventCategoriesUrl } from '../events/events-api';
import { eventDto, settle } from '../events/events.testing';
import { RegistrationsPage } from './registrations-page';
import { eventRegistrationsUrl } from './staff-registrations-api';

const EVENT = eventDto({ endDate: '2099-03-13', startDate: '2099-03-13' });
const URL = eventRegistrationsUrl(EVENT.id);

const row = (patch: Partial<StaffRegistrationDto>): StaffRegistrationDto => ({
  id: `r${patch.raceNumber}`,
  raceNumber: '1',
  pilot: { id: 'p', name: 'Piloto', email: 'p@mxpro.test' },
  source: 'PUBLIC',
  category: { id: 'mx2', name: 'MX2' },
  bike: 'Honda CRF 250F',
  team: null,
  whatsapp: null,
  status: 'CONFIRMED',
  paymentReceived: true,
  holdExpiresAt: null,
  inspectionStatus: 'PENDING',
  inspectedAt: null,
  inspectedBy: null,
  createdAt: '2027-01-01T00:00:00.000Z',
  entryFeeCents: 15000,
  balanceCents: 0,
  differencePix: null,
  ...patch,
});

const ROWS: StaffRegistrationDto[] = [
  row({ raceNumber: '05', pilot: { id: '2', name: 'Gabriela Nunes', email: 'g@mxpro.test' }, category: { id: 'fem', name: 'Feminino' }, bike: 'Husqvarna FC 250' }),
  row({ raceNumber: '27', pilot: { id: '1', name: 'Rafael Menezes', email: 'r@mxpro.test' }, team: 'Equipe Exemplo', inspectionStatus: 'APPROVED' }),
  row({ raceNumber: '72', pilot: { id: '4', name: 'Marcos Veloso', email: 'm@mxpro.test' }, category: { id: 'mx1', name: 'MX1' }, status: 'EXPIRED' }),
  row({ raceNumber: '88', pilot: { id: '3', name: 'Lucas Andrade', email: 'l@mxpro.test' }, status: 'PENDING_PAYMENT', paymentReceived: false }),
  row({ raceNumber: '90', pilot: { id: '6', name: 'Caio Lopes', email: 'c@mxpro.test' }, category: { id: 'mx1', name: 'MX1' }, status: 'EXPIRED', paymentReceived: false }),
];

describe('RegistrationsPage (/painel/inscricoes)', () => {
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

  async function setup({ role = 'SECRETARY' as Role, event = EVENT as EventDto, rows = ROWS } = {}) {
    TestBed.configureTestingModule({ providers: [provideRouter([]), provideTestHttp()] });
    http = TestBed.inject(HttpTestingController);
    await signInAs(role);
    const fixture = TestBed.createComponent(RegistrationsPage);
    // Evento cancelado nunca é o padrão do seletor: chega pela URL (?evento=).
    if (event.status === 'CANCELED') fixture.componentRef.setInput('evento', event.id);
    fixture.detectChanges();
    await settle();
    http.expectOne(EVENTS_URL).flush({ events: [event] });
    await settle();
    TestBed.tick();
    http.expectOne(eventRegistrationsUrl(event.id)).flush({ registrations: rows });
    await settle();
    await fixture.whenStable();
    el = fixture.nativeElement as HTMLElement;
    return fixture;
  }

  /** Texto de cada célula; linhas em blocos separados (nome / e-mail) viram "nome e-mail". */
  const cellText = (td: Element) => {
    const blocks = [...td.querySelectorAll('span.block')];
    const text = blocks.length ? blocks.map((b) => b.textContent).join(' ') : td.textContent;
    return text?.replace(/\s+/g, ' ').trim();
  };
  const bodyRows = () => [...el.querySelectorAll('tbody tr')].map((tr) => [...tr.querySelectorAll('td')].map(cellText));
  const numbers = () => bodyRows().map((r) => r[0]);
  const button = (text: string, root: ParentNode = el) => [...root.querySelectorAll('button')].find((b) => b.textContent?.replace(/\s+/g, ' ').trim().startsWith(text));

  it('colunas do PDF com selos de pagamento e vistoria, e o rodapé de totais', async () => {
    await setup();
    expect(el.querySelector('h1')?.textContent).toContain('Inscritos - Check-in e vistoria');
    const rows = bodyRows();
    expect(rows[0]!.slice(0, 6)).toEqual(['05', 'Gabriela Nunes g@mxpro.test', 'Feminino', 'Husqvarna FC 250', 'Pago', 'Pendente']);
    expect(rows[1]!.slice(1, 2)).toEqual(['Rafael Menezes Equipe Exemplo']); // equipe no lugar do e-mail quando há
    expect(rows[2]!.slice(4, 6)).toEqual(['Pago sem vaga', '-']);
    expect(rows[3]!.slice(4, 6)).toEqual(['Pendente', 'Pendente']);
    expect(el.textContent).toContain('3 inscritos • 2 pagos • 1 vistoria aprovada');
    expect(el.textContent).toContain('1 piloto pagou depois do prazo da reserva');
  });

  it('inscrição manual aparece como "Manual" e conta como paga no rodapé', async () => {
    await setup({ rows: [row({ raceNumber: '31', pilot: { id: '9', name: 'Bruno Lima', email: 'b@mxpro.test' }, source: 'MANUAL' })] });
    expect(bodyRows()[0]![4]).toBe('Manual');
    expect(el.textContent).toContain('1 inscrito • 1 pago');
  });

  it('botão "Nova inscrição" abre o diálogo e, ao criar, avisa e recarrega a lista', async () => {
    const fixture = await setup();
    button('Nova inscrição')!.click();
    await settle();
    expect(el.querySelector<HTMLDialogElement>('dialog[aria-labelledby=manual-registration-title]')!.open).toBe(true);
    http.expectOne((r) => r.url.endsWith('/categories')).flush({ categories: [] });
    fixture.debugElement.query((d) => d.name === 'app-manual-registration-dialog').componentInstance.created.emit(ROWS[0]);
    await settle();
    http.expectOne(URL).flush({ registrations: ROWS });
    await settle();
    await fixture.whenStable();
    expect(TestBed.inject(ToastService).toasts().map((t) => t.message)).toContain('Inscrição confirmada.');
  });

  it('WhatsApp da inscrição: aparece com o piloto e o "Enviar por WhatsApp" da diferença abre a conversa com ele', async () => {
    const owing = row({
      raceNumber: '27',
      pilot: { id: '1', name: 'Rafael Menezes', email: 'r@mxpro.test' },
      whatsapp: '5583999990000',
      balanceCents: 5000,
      differencePix: { paymentId: 'p1', amountCents: 5000, feeCents: 0, pixCopyPaste: '000201PIX', expiresAt: '2099-03-13T12:00:00.000Z' },
    });
    const fixture = await setup({ role: 'ORGANIZER', rows: [owing] });
    expect(bodyRows()[0]![1]).toBe('Rafael Menezes r@mxpro.test WhatsApp (83) 99999-0000');
    button('Diferença', el.querySelector('tbody')!)!.click();
    await fixture.whenStable();
    const difference = el.querySelector<HTMLDialogElement>('dialog[aria-labelledby=difference-title]')!;
    expect(difference.textContent).toContain('WhatsApp (83) 99999-0000');
    const link = [...difference.querySelectorAll('a')].find((a) => a.textContent?.includes('Enviar por WhatsApp'))!;
    expect(link.getAttribute('href')).toMatch(/^https:\/\/wa\.me\/5583999990000\?text=/);
  });

  it('troca de categoria só para o organizador; com saldo, selo e botão "Diferença"', async () => {
    const owing = row({ raceNumber: '27', pilot: { id: '1', name: 'Rafael Menezes', email: 'r@mxpro.test' }, balanceCents: 5000 });
    await setup({ rows: [owing] });
    expect(bodyRows()[0]![4]).toBe('PagoFalta R$ 50,00'); // dois selos lado a lado
    expect(button('Diferença')).toBeDefined();
    expect(button('Trocar categoria', el.querySelector('tbody')!)).toBeUndefined();
    TestBed.resetTestingModule();

    const fixture = await setup({ role: 'ORGANIZER', rows: [owing] });
    button('Trocar categoria', el.querySelector('tbody')!)!.click();
    await settle();
    expect(el.querySelector<HTMLDialogElement>('dialog[aria-labelledby=change-category-title]')!.open).toBe(true);
    http.expectOne(eventCategoriesUrl(EVENT.id)).flush({ categories: [] });
    // Trocou para uma categoria mais barata: avisa, recarrega e já abre o diálogo da diferença.
    const changed = { ...owing, category: { id: 'fem', name: 'Feminino' }, balanceCents: -5000 };
    fixture.debugElement.query((d) => d.name === 'app-change-category-dialog').componentInstance.changed.emit(changed);
    await settle();
    http.expectOne(URL).flush({ registrations: [changed] });
    await settle();
    await fixture.whenStable();
    expect(TestBed.inject(ToastService).toasts().map((t) => t.message)).toContain('Rafael Menezes agora está em Feminino. Há diferença a devolver.');
    const difference = el.querySelector<HTMLDialogElement>('dialog[aria-labelledby=difference-title]')!;
    expect(difference.open).toBe(true);
    expect(difference.textContent).toContain('Devolver R$ 50,00 ao piloto.');
    expect(button('Registrar devolução', difference)).toBeDefined();
  });

  it('atalhos, categoria e busca filtram a lista', async () => {
    const fixture = await setup();
    button('Sem vistoria')!.click();
    await fixture.whenStable();
    expect(numbers()).toEqual(['05']);
    button('Pendentes')!.click();
    await fixture.whenStable();
    expect(numbers()).toEqual(['88']);
    button('Pago sem vaga')!.click();
    await fixture.whenStable();
    expect(numbers()).toEqual(['72']);
    button('Todos')!.click();
    const search = el.querySelector<HTMLInputElement>('input[type=search]')!;
    search.value = 'rafael';
    search.dispatchEvent(new Event('input'));
    await fixture.whenStable();
    expect(numbers()).toEqual(['27']);
    search.value = '5';
    search.dispatchEvent(new Event('input'));
    await fixture.whenStable();
    expect(numbers()).toEqual(['05']);
    search.value = '';
    search.dispatchEvent(new Event('input'));
    const category = el.querySelector<HTMLSelectElement>('#registrations-category')!;
    category.value = 'mx2';
    category.dispatchEvent(new Event('change'));
    await fixture.whenStable();
    expect(numbers()).toEqual(['27', '88']);
  });

  it('aprovar vistoria: chama a API e atualiza só aquela linha', async () => {
    const fixture = await setup();
    button('Aprovar')!.click();
    await settle();
    const req = http.expectOne(`${URL}/r05/inspection`);
    expect(req.request.method).toBe('PATCH');
    expect(req.request.body).toEqual({ status: 'APPROVED' });
    req.flush({ ...ROWS[0]!, inspectionStatus: 'APPROVED', inspectedAt: '2027-03-13T10:00:00.000Z' });
    await settle();
    await fixture.whenStable();
    expect(bodyRows()[0]![5]).toBe('Aprovada');
    expect(el.textContent).toContain('2 vistorias aprovadas');
    http.expectNone(URL); // sem recarregar a lista inteira
  });

  it('trocar nº: diálogo com motivo; recusa local e erro da API no campo; sucesso atualiza a linha', async () => {
    const fixture = await setup();
    const dialog = el.querySelector('dialog')!;
    [...el.querySelectorAll('button')].find((b) => b.getAttribute('aria-label') === 'Trocar o número 27')!.click();
    await fixture.whenStable();
    expect(dialog.open).toBe(true);
    const inputs = dialog.querySelectorAll<HTMLInputElement>('input');
    expect(inputs[0]!.value).toBe('27');

    button('Trocar número', dialog)!.click(); // mesmo número e sem motivo
    await fixture.whenStable();
    expect(dialog.textContent).toContain('Este já é o número da inscrição.');
    expect(dialog.textContent).toContain('Informe o motivo da troca');
    http.expectNone(`${URL}/r27/race-number`);

    inputs[0]!.value = '88';
    inputs[0]!.dispatchEvent(new Event('input'));
    inputs[1]!.value = 'Placa nova da moto';
    inputs[1]!.dispatchEvent(new Event('input'));
    button('Trocar número', dialog)!.click();
    await settle();
    http.expectOne(`${URL}/r27/race-number`).flush(
      { code: 'VALIDATION_ERROR', message: 'Dados inválidos.', details: [{ field: 'raceNumber', message: 'O número 88 já está em uso nesta categoria. Escolha outro.' }] },
      { status: 400, statusText: 'Bad Request' },
    );
    await settle();
    await fixture.whenStable();
    expect(dialog.textContent).toContain('O número 88 já está em uso');

    inputs[0]!.value = '127';
    inputs[0]!.dispatchEvent(new Event('input'));
    button('Trocar número', dialog)!.click();
    await settle();
    const req = http.expectOne(`${URL}/r27/race-number`);
    expect(req.request.body).toEqual({ raceNumber: '127', reason: 'Placa nova da moto' });
    req.flush({ ...ROWS[1]!, raceNumber: '127' });
    await settle();
    await fixture.whenStable();
    expect(dialog.open).toBe(false);
    expect(numbers()).toContain('127');
  });

  it('evento cancelado: só consulta (sem ações)', async () => {
    await setup({ event: { ...EVENT, status: 'CANCELED' } });
    expect(button('Aprovar')).toBeUndefined();
    expect(el.querySelectorAll('thead th')).toHaveLength(6);
  });

  it('evento sem inscrições: orienta sobre o link público', async () => {
    await setup({ rows: [] });
    expect(el.textContent).toContain('Nenhuma inscrição neste evento ainda.');
    expect(el.textContent).toContain('0 inscritos • 0 pagos • 0 vistorias aprovadas');
  });

  describe('baixa manual de pagamento', () => {
    const payButtons = () => [...el.querySelectorAll('button')].filter((b) => b.getAttribute('aria-label')?.startsWith('Confirmar pagamento'));
    const dialog = () => el.querySelector<HTMLDialogElement>('dialog[aria-labelledby=confirm-payment-title]')!;
    const FEE = { id: 'mx2', eventId: EVENT.id, category: { id: 'c', name: 'MX2' }, modality: 'MOTOCROSS', entryFeeCents: 15000, maxEntries: null, heatCount: 2 };

    /** Abre o diálogo da linha e responde a busca do valor (categorias do evento). */
    async function openFor(raceNumber: string) {
      const fixture = await setup();
      [...el.querySelectorAll('button')].find((b) => b.getAttribute('aria-label') === `Confirmar pagamento do nº ${raceNumber}`)!.click();
      await settle();
      TestBed.tick();
      http.expectOne(eventCategoriesUrl(EVENT.id)).flush({ categories: [FEE] });
      await settle();
      await fixture.whenStable();
      return fixture;
    }

    it('botão só em "Pendente" e "Vencida" (inclui pago sem vaga); pago não tem', async () => {
      const fixture = await setup();
      expect(payButtons().map((b) => b.getAttribute('aria-label'))).toEqual(['Confirmar pagamento do nº 72', 'Confirmar pagamento do nº 88']);
      button('Vencidas')!.click();
      await fixture.whenStable();
      expect(payButtons().map((b) => b.getAttribute('aria-label'))).toEqual(['Confirmar pagamento do nº 90']);
    });

    it('organizador também vê o botão; evento cancelado e piloto não', async () => {
      await setup({ role: 'ORGANIZER' });
      expect(payButtons()).toHaveLength(2);
      TestBed.resetTestingModule();
      await setup({ event: { ...EVENT, status: 'CANCELED' } });
      expect(payButtons()).toHaveLength(0);
    });

    it('"Todos" não mostra vencidas sem pagamento; o atalho "Vencidas" mostra, com a contagem', async () => {
      const fixture = await setup();
      expect(numbers()).toEqual(['05', '27', '72', '88']);
      expect(button('Vencidas (1)')).toBeTruthy();
      button('Vencidas')!.click();
      await fixture.whenStable();
      expect(numbers()).toEqual(['90']);
      expect(bodyRows()[0]![4]).toBe('Vencida');
    });

    it('diálogo: piloto, categoria, valor em reais, aviso e motivo padrão; envia, avisa e recarrega', async () => {
      const fixture = await openFor('88');
      expect(dialog().open).toBe(true);
      expect(dialog().textContent).toContain('Lucas Andrade');
      expect(dialog().textContent).toContain('MX2');
      expect(dialog().textContent).toContain('R$ 150,00');
      expect(dialog().textContent).toContain('Confira o comprovante antes de confirmar.');
      expect(dialog().querySelector('textarea')!.value).toBe('Comprovante conferido');

      button('Confirmar pagamento', dialog())!.click();
      await settle();
      const req = http.expectOne(`${URL}/r88/confirm-payment`);
      expect(req.request.method).toBe('POST');
      expect(req.request.body).toEqual({ reason: 'Comprovante conferido' });
      req.flush({ ...ROWS[3]!, status: 'CONFIRMED', paymentReceived: true });
      await settle();
      TestBed.tick();
      http.expectOne(URL).flush({ registrations: ROWS });
      await settle();
      await fixture.whenStable();
      expect(dialog().open).toBe(false);
      expect(TestBed.inject(ToastService).toasts().map((t) => t.message)).toContain('Pagamento confirmado');
    });

    it('motivo curto demais: não envia e mostra o motivo', async () => {
      const fixture = await openFor('88');
      const reason = dialog().querySelector('textarea')!;
      reason.value = 'ok';
      reason.dispatchEvent(new Event('input'));
      button('Confirmar pagamento', dialog())!.click();
      await fixture.whenStable();
      expect(dialog().textContent).toContain('ao menos 3 caracteres');
      http.expectNone(`${URL}/r88/confirm-payment`);
    });

    it('409 da API (sem vaga): mostra a mensagem no diálogo e não fecha', async () => {
      const fixture = await openFor('72');
      button('Confirmar pagamento', dialog())!.click();
      await settle();
      http.expectOne(`${URL}/r72/confirm-payment`).flush(
        { code: 'NO_SLOT', message: 'Não há mais vaga ou o número foi ocupado nesta categoria.' },
        { status: 409, statusText: 'Conflict' },
      );
      await settle();
      // 409: recarrega a lista para mostrar a situação real da inscrição.
      TestBed.tick();
      http.expectOne(URL).flush({ registrations: ROWS });
      await settle();
      await fixture.whenStable();
      expect(dialog().open).toBe(true);
      expect(dialog().querySelector('[role=alert]')?.textContent).toContain('Não há mais vaga ou o número foi ocupado');
      expect(TestBed.inject(ToastService).toasts()).toHaveLength(0);
    });

    it('pedido anterior ainda em andamento: o botão do diálogo novo fica desabilitado', async () => {
      const fixture = await openFor('72');
      button('Confirmar pagamento', dialog())!.click();
      await settle();
      const pending = http.expectOne(`${URL}/r72/confirm-payment`);
      dialog().close(); // Esc durante o pedido
      [...el.querySelectorAll('button')].find((b) => b.getAttribute('aria-label') === 'Confirmar pagamento do nº 88')!.click();
      await settle();
      TestBed.tick();
      http.expectOne(eventCategoriesUrl(EVENT.id)).flush({ categories: [FEE] });
      await settle();
      await fixture.whenStable();
      expect(dialog().open).toBe(true);
      expect(button('Confirmar pagamento', dialog())!.disabled).toBe(true);
      pending.flush({ ...ROWS[2]!, status: 'CONFIRMED' });
      await settle();
      TestBed.tick();
      http.expectOne(URL).flush({ registrations: ROWS });
      await settle();
      await fixture.whenStable();
    });

    it('só vencidas sem pagamento: "Todos" manda ver a aba Vencidas', async () => {
      await setup({ rows: [ROWS[4]!] });
      expect(el.textContent).toContain('Nenhuma inscrição ativa. Veja a aba Vencidas.');
    });
  });
});
