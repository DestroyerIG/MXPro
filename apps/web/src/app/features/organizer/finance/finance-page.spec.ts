import { HttpTestingController } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import type { MercadoPagoConnectionDto, PaymentSettingsDto, Role } from '@mxpro/shared';
import { provideTestHttp, signInAs } from '../../../core/auth/session.testing';
import { ToastService } from '../../../shared/ui/toast/toast.service';
import { settle } from '../events/events.testing';
import { FinancePage } from './finance-page';
import { EXTERNAL_NAVIGATION, MERCADO_PAGO_URL, PAYMENT_SETTINGS_URL } from './payments-api';

const CONNECTED: MercadoPagoConnectionDto = {
  configured: true,
  account: {
    mpUserId: '241983636',
    liveMode: true,
    connectedAt: '2026-11-21T13:00:00.000Z',
    connectedBy: { id: 'u1', name: 'Marina Duarte' },
    expiresAt: '2027-05-20T13:00:00.000Z',
  },
};

const MP_SETTINGS: PaymentSettingsDto = {
  paymentMode: 'MERCADO_PAGO',
  manualPixKey: null,
  manualPixName: null,
  manualPixCity: null,
  manualPixWhatsapp: null,
  serviceFeePercentBp: 0,
  serviceFeeFixedCents: 0,
};

describe('FinancePage (conta do Mercado Pago)', () => {
  let http: HttpTestingController;
  let el: HTMLElement;
  const navigate = vi.fn();

  beforeAll(() => {
    // jsdom não implementa o <dialog> modal.
    HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) {
      this.open = true;
    };
    HTMLDialogElement.prototype.close ??= function (this: HTMLDialogElement) {
      this.open = false;
    };
  });

  async function setup(
    connection: MercadoPagoConnectionDto | null,
    { role = 'ORGANIZER' as Role, result = undefined as string | undefined, settings = MP_SETTINGS as PaymentSettingsDto } = {},
  ) {
    navigate.mockReset();
    TestBed.configureTestingModule({
      providers: [provideRouter([]), provideTestHttp(), { provide: EXTERNAL_NAVIGATION, useValue: navigate }],
    });
    http = TestBed.inject(HttpTestingController);
    await signInAs(role);
    const fixture = TestBed.createComponent(FinancePage);
    if (result) fixture.componentRef.setInput('mercadopago', result);
    fixture.detectChanges();
    await settle();
    if (connection) http.expectOne(MERCADO_PAGO_URL).flush(connection);
    if (role === 'ORGANIZER') http.expectOne(PAYMENT_SETTINGS_URL).flush(settings);
    await settle();
    await fixture.whenStable();
    el = fixture.nativeElement as HTMLElement;
    return fixture;
  }
  const button = (text: string) => [...el.querySelectorAll('button')].find((b) => b.textContent?.trim() === text);

  it('sem credenciais no servidor: explica o que configurar, sem botão de conectar', async () => {
    await setup({ configured: false, account: null });
    expect(el.textContent).toContain('MP_CLIENT_ID');
    expect(button('Conectar Mercado Pago')).toBeUndefined();
  });

  it('conectar: pede a URL à API e leva ao Mercado Pago', async () => {
    const fixture = await setup({ configured: true, account: null });
    button('Conectar Mercado Pago')!.click();
    await settle();
    const req = http.expectOne(`${MERCADO_PAGO_URL}/connect`);
    expect(req.request.method).toBe('POST');
    req.flush({ authorizationUrl: 'https://auth.mercadopago.com/authorization?client_id=1' });
    await settle();
    await fixture.whenStable();
    expect(navigate).toHaveBeenCalledWith('https://auth.mercadopago.com/authorization?client_id=1');
  });

  it('erro ao iniciar a conexão aparece na tela e o botão volta a funcionar', async () => {
    const fixture = await setup({ configured: true, account: null });
    button('Conectar Mercado Pago')!.click();
    await settle();
    http
      .expectOne(`${MERCADO_PAGO_URL}/connect`)
      .flush({ code: 'MP_NOT_CONFIGURED', message: 'Integração não configurada.' }, { status: 409, statusText: 'Conflict' });
    await settle();
    await fixture.whenStable();
    expect(el.querySelector('[role="alert"]')?.textContent).toContain('Integração não configurada.');
    expect(button('Conectar Mercado Pago')!.disabled).toBe(false);
    expect(navigate).not.toHaveBeenCalled();
  });

  it('conectada: mostra a conta, quem conectou e a validade; nenhum token aparece', async () => {
    await setup(CONNECTED);
    expect(el.textContent).toContain('Conectada');
    expect(el.textContent).toContain('241983636');
    expect(el.textContent).toContain('por Marina Duarte');
    expect(el.textContent).not.toContain('Conta de teste');
  });

  it('conta de teste (sandbox) é sinalizada', async () => {
    await setup({ ...CONNECTED, account: { ...CONNECTED.account!, liveMode: false } });
    expect(el.textContent).toContain('Conta de teste');
  });

  it('desconectar pede confirmação e recarrega', async () => {
    const fixture = await setup(CONNECTED);
    button('Desconectar')!.click();
    await fixture.whenStable();
    const dialog = el.querySelector('dialog')!;
    expect(dialog.open).toBe(true);
    [...dialog.querySelectorAll('button')].find((b) => b.textContent?.trim() === 'Desconectar')!.click();
    await settle();
    const req = http.expectOne(MERCADO_PAGO_URL);
    expect(req.request.method).toBe('DELETE');
    req.flush(null);
    await settle();
    TestBed.tick();
    http.expectOne(MERCADO_PAGO_URL).flush({ configured: true, account: null });
    await settle();
    await fixture.whenStable();
    expect(button('Conectar Mercado Pago')).toBeTruthy();
  });

  it('volta do Mercado Pago com o resultado na URL: mostra a mensagem certa', async () => {
    await setup(CONNECTED, { result: 'conectado' });
    expect(el.querySelector('[role="status"]')?.textContent).toContain('Conta do Mercado Pago conectada');
  });

  it('resultado desconhecido na URL é ignorado', async () => {
    await setup(CONNECTED, { result: '<script>' });
    expect(el.querySelector('p[role="status"]')).toBeNull();
  });

  it('secretaria: aviso, sem buscar a conta', async () => {
    await setup(null, { role: 'SECRETARY' });
    http.expectNone(MERCADO_PAGO_URL);
    http.expectNone(PAYMENT_SETTINGS_URL);
    expect(el.textContent).toContain('Só o organizador');
  });

  describe('forma de recebimento', () => {
    const field = (label: string) => {
      const l = [...el.querySelectorAll('label')].find((x) => x.textContent?.replace(/\s+/g, ' ').trim().startsWith(label))!;
      return el.querySelector<HTMLInputElement>('#' + l.getAttribute('for'))!;
    };
    const type = (input: HTMLInputElement, value: string) => {
      input.value = value;
      input.dispatchEvent(new Event('input'));
    };
    const radio = (value: string) => el.querySelector<HTMLInputElement>(`input[type=radio][value=${value}]`)!;

    it('mostra o modo salvo, os dados e as dicas', async () => {
      await setup(CONNECTED, {
        settings: { paymentMode: 'MANUAL_PIX', manualPixKey: 'pix@clube.com.br', manualPixName: 'Clube MX', manualPixCity: 'Campina Grande', manualPixWhatsapp: '5583999990000', serviceFeePercentBp: 0, serviceFeeFixedCents: 0 },
      });
      expect(el.textContent).toContain('Mercado Pago (confirma sozinho)');
      expect(el.textContent).toContain('Pix manual (a secretaria confirma)');
      expect(radio('MANUAL_PIX').checked).toBe(true);
      expect(radio('MERCADO_PAGO').checked).toBe(false);
      expect(field('Chave Pix').value).toBe('pix@clube.com.br');
      expect(field('WhatsApp').value).toBe('5583999990000');
      expect(el.textContent).toContain('E-mail, celular com +55, CPF/CNPJ só com números ou chave aleatória.');
      expect(el.textContent).toContain('Com DDI e DDD, só números. Ex.: 5583999990000.');
    });

    it('salva o modo e TODOS os campos (vazios incluídos) e avisa', async () => {
      const fixture = await setup(CONNECTED);
      radio('MANUAL_PIX').click();
      type(field('Chave Pix'), ' pix@clube.com.br ');
      type(field('Nome do recebedor'), 'Clube MX');
      type(field('Cidade'), 'Campina Grande');
      button('Salvar forma de recebimento')!.click();
      await settle();
      const req = http.expectOne(PAYMENT_SETTINGS_URL);
      expect(req.request.method).toBe('PUT');
      expect(req.request.body).toEqual({
        paymentMode: 'MANUAL_PIX',
        manualPixKey: 'pix@clube.com.br',
        manualPixName: 'Clube MX',
        manualPixCity: 'Campina Grande',
        manualPixWhatsapp: '',
        serviceFeePercentBp: 0,
        serviceFeeFixedCents: 0,
      });
      req.flush({ ...MP_SETTINGS, paymentMode: 'MANUAL_PIX', manualPixKey: 'pix@clube.com.br', manualPixName: 'Clube MX', manualPixCity: 'Campina Grande' });
      await settle();
      await fixture.whenStable();
      expect(TestBed.inject(ToastService).toasts().map((t) => t.message)).toContain('Forma de recebimento salva.');
    });

    it('taxa do Mercado Pago: mostra o exemplo, valida e envia em centésimos/centavos', async () => {
      await setup(CONNECTED);
      type(field('Percentual'), '25');
      button('Salvar forma de recebimento')!.click();
      await settle();
      expect(el.textContent).toContain('Use no máximo 20%.');
      http.expectNone(PAYMENT_SETTINGS_URL);
      type(field('Percentual'), '0,99');
      type(field('Valor fixo'), '0,40');
      await settle();
      expect(el.textContent).toContain('Ex.: inscrição de R$ 150,00: o piloto paga R$ 151,91 e você recebe R$ 150,00.');
      button('Salvar forma de recebimento')!.click();
      await settle();
      const req = http.expectOne(PAYMENT_SETTINGS_URL);
      expect(req.request.body).toMatchObject({ paymentMode: 'MERCADO_PAGO', serviceFeePercentBp: 99, serviceFeeFixedCents: 40 });
      req.flush({ ...MP_SETTINGS, serviceFeePercentBp: 99, serviceFeeFixedCents: 40 });
      await settle();
    });

    it('erro da API: mensagem geral e erro ao lado do campo', async () => {
      const fixture = await setup(CONNECTED);
      radio('MANUAL_PIX').click();
      button('Salvar forma de recebimento')!.click();
      await settle();
      http.expectOne(PAYMENT_SETTINGS_URL).flush(
        {
          code: 'VALIDATION_ERROR',
          message: 'Dados inválidos.',
          details: [
            { field: 'manualPixKey', message: 'Informe a chave Pix.' },
            { field: 'manualPixCity', message: 'Informe a cidade.' },
          ],
        },
        { status: 400, statusText: 'Bad Request' },
      );
      await settle();
      await fixture.whenStable();
      expect(el.querySelector('form [role="alert"]')?.textContent).toContain('Dados inválidos.');
      const keyError = field('Chave Pix').closest('ui-form-field')!;
      expect(keyError.textContent).toContain('Informe a chave Pix.');
      expect(field('Cidade').closest('ui-form-field')!.textContent).toContain('Informe a cidade.');
      expect(field('Nome do recebedor').closest('ui-form-field')!.textContent).not.toContain('Informe');

      // Editar o campo faz o erro da API daquele campo sumir (o da cidade continua).
      type(field('Chave Pix'), 'pix@clube.com.br');
      await fixture.whenStable();
      expect(field('Chave Pix').closest('ui-form-field')!.textContent).not.toContain('Informe a chave Pix.');
      expect(field('Cidade').closest('ui-form-field')!.textContent).toContain('Informe a cidade.');
    });
  });
});
