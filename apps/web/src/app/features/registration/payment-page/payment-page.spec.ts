import { HttpTestingController } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import type { RegistrationDto } from '@mxpro/shared';
import { provideTestHttp, signInAs } from '../../../core/auth/session.testing';
import { settle } from '../../organizer/events/events.testing';
import { registrationUrl } from '../registration-api';
import { PAYMENT_POLL_MS, PaymentPage } from './payment-page';

const ID = 'reg-1';
const inMinutes = (n: number) => new Date(Date.now() + n * 60_000).toISOString();

function registration(patch: Partial<RegistrationDto> = {}): RegistrationDto {
  return {
    id: ID,
    event: { id: 'ev-1', name: 'Copa Verão de Motocross - Etapa 2', startDate: '2027-03-13', timeZone: 'America/Sao_Paulo', logoVersion: null },
    category: { id: 'ec-mx2', name: 'MX2' },
    raceNumber: '27',
    bike: 'Honda CRF 250F',
    team: 'Equipe Exemplo',
    whatsapp: null,
    status: 'PENDING_PAYMENT',
    entryFeeCents: 15000,
    holdExpiresAt: inMinutes(28),
    confirmedAt: null,
    pix: { paymentId: 'pay-1', status: 'PENDING', amountCents: 15000, feeCents: 0, pixCopyPaste: '00020126580014br.gov.bcb.pix0136chave', expiresAt: inMinutes(28), mode: 'MERCADO_PAGO', manual: null },
    paymentReceived: false,
    ...patch,
  };
}

describe('PaymentPage (/minhas-inscricoes/:id)', () => {
  let http: HttpTestingController;
  let el: HTMLElement;

  afterEach(() => {
    vi.useRealTimers();
  });

  async function setup(reg: RegistrationDto | null) {
    TestBed.configureTestingModule({ providers: [provideRouter([]), provideTestHttp()] });
    http = TestBed.inject(HttpTestingController);
    await signInAs('PILOT');
    const fixture = TestBed.createComponent(PaymentPage);
    fixture.componentRef.setInput('id', ID);
    fixture.detectChanges();
    await settle();
    const req = http.expectOne(registrationUrl(ID));
    if (reg) req.flush(reg);
    else req.flush({ code: 'REGISTRATION_NOT_FOUND', message: 'Inscrição não encontrada.' }, { status: 404, statusText: 'Not Found' });
    await settle();
    await fixture.whenStable();
    el = fixture.nativeElement as HTMLElement;
    return fixture;
  }
  const button = (text: string) => [...el.querySelectorAll('button')].find((b) => b.textContent?.trim() === text);

  it('aguardando: QR Code, copiar código e "Aguardando pagamento…" com o prazo; resumo da inscrição', async () => {
    await setup(registration());
    expect(el.querySelector('app-pix-qr path')?.getAttribute('d')).toMatch(/^M\d+ \d+h1v1h-1z/);
    expect(el.querySelector('[role="status"]')?.textContent).toContain('Aguardando pagamento…');
    expect(el.textContent).toMatch(/R\$\s150,00 • Pix válido até \d{2}:\d{2}/);
    expect(el.textContent).toMatch(/faltam 2\d:\d{2}/);
    expect(el.textContent).toContain('Nº de largada');
    expect(el.querySelector<HTMLTextAreaElement>('textarea')?.value).toBe('00020126580014br.gov.bcb.pix0136chave');
  });

  it('Pix com taxa do Mercado Pago: total no QR e de onde vem a diferença', async () => {
    const pix = { ...registration().pix!, amountCents: 15150, feeCents: 150 };
    await setup(registration({ pix }));
    expect(el.querySelector('[role="status"]')?.textContent?.replace(/\s+/g, ' ')).toContain(
      'R$ 151,50 (R$ 150,00 + R$ 1,50 de taxa do Mercado Pago) • Pix válido até',
    );
  });

  it('sem logo, nenhuma imagem; com logo, <img> com ?v= e alt do evento', async () => {
    await setup(registration());
    expect(el.querySelector('img')).toBeNull();
    TestBed.resetTestingModule();
    await setup(registration({ event: { ...registration().event, logoVersion: 'abc123' } }));
    const img = el.querySelector('img')!;
    expect(img.getAttribute('src')).toBe('/api/public/events/ev-1/logo?v=abc123');
    expect(img.getAttribute('alt')).toBe('Logo do Copa Verão de Motocross - Etapa 2');
    expect(img.classList).toContain('max-h-24');
  });

  it('copiar código Pix usa a área de transferência', async () => {
    const writeText = vi.fn(() => Promise.resolve());
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    const fixture = await setup(registration());
    button('Copiar código Pix')!.click();
    await settle();
    await fixture.whenStable();
    expect(writeText).toHaveBeenCalledWith('00020126580014br.gov.bcb.pix0136chave');
    expect(button('Código copiado')).toBeTruthy();
  });

  it('pergunta de tempos em tempos e muda sozinha para "Inscrição confirmada!"', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    const fixture = await setup(registration());
    vi.advanceTimersByTime(PAYMENT_POLL_MS - 1000);
    TestBed.tick();
    http.expectNone(registrationUrl(ID));
    vi.advanceTimersByTime(1000);
    TestBed.tick();
    http.expectOne(registrationUrl(ID)).flush(registration({ status: 'CONFIRMED', pix: null, holdExpiresAt: null, paymentReceived: true }));
    await settle();
    await fixture.whenStable();
    expect(el.querySelector('[role="status"]')?.textContent).toContain('Inscrição confirmada!');
    // Confirmada: para de perguntar.
    vi.advanceTimersByTime(PAYMENT_POLL_MS * 2);
    TestBed.tick();
    http.expectNone(registrationUrl(ID));
  });

  it('prazo vencido: "Gerar novo Pix" pede outro e mostra o QR novo', async () => {
    const fixture = await setup(registration({ status: 'EXPIRED', pix: null, holdExpiresAt: null }));
    expect(el.textContent).toContain('O prazo para pagar terminou.');
    button('Gerar novo Pix')!.click();
    await settle();
    const req = http.expectOne(`${registrationUrl(ID)}/pix`);
    expect(req.request.method).toBe('POST');
    req.flush({ registration: registration(), pixError: null });
    await settle();
    await fixture.whenStable();
    expect(el.querySelector('[role="status"]')?.textContent).toContain('Aguardando pagamento…');
  });

  it('novo Pix recusado (número ocupado): explica e oferece nova inscrição', async () => {
    const fixture = await setup(registration({ status: 'EXPIRED', pix: null, holdExpiresAt: null }));
    button('Gerar novo Pix')!.click();
    await settle();
    http.expectOne(`${registrationUrl(ID)}/pix`).flush(
      { code: 'VALIDATION_ERROR', message: 'Dados inválidos.', details: [{ field: 'raceNumber', message: 'O número 27 já está em uso nesta categoria. Escolha outro.' }] },
      { status: 400, statusText: 'Bad Request' },
    );
    await settle();
    TestBed.tick();
    http.expectOne(registrationUrl(ID)).flush(registration({ status: 'EXPIRED', pix: null, holdExpiresAt: null }));
    await settle();
    await fixture.whenStable();
    expect(el.querySelector('[role="alert"]')?.textContent).toContain('O número 27 já está em uso');
    expect(el.querySelector('[role="alert"] a')?.getAttribute('href')).toBe('/inscricao/ev-1');
  });

  it('"pago sem vaga": avisa que o Pix foi recebido e NÃO oferece pagar de novo', async () => {
    await setup(registration({ status: 'EXPIRED', pix: null, holdExpiresAt: null, paymentReceived: true }));
    expect(el.textContent).toContain('Recebemos o seu Pix.');
    expect(el.textContent).toContain('Não pague de novo.');
    expect(button('Gerar novo Pix')).toBeUndefined();
    expect(el.textContent).toContain('Pagamento recebido, vaga em análise');
  });

  describe('Pix manual', () => {
    const MANUAL_CODE = '3F2A9C1B7D4E58A06B91C2D3E';
    const manualPix = (whatsapp: string | null) => ({
      paymentId: 'pay-2',
      status: 'PENDING' as const,
      amountCents: 15000,
      feeCents: 0,
      pixCopyPaste: '00020126360014br.gov.bcb.pix0114pix@clube.com.br',
      expiresAt: inMinutes(48 * 60),
      mode: 'MANUAL_PIX' as const,
      manual: { key: 'pix@clube.com.br', name: 'CLUBE MX', whatsapp, code: MANUAL_CODE },
    });

    it('mostra QR, chave, recebedor, código e o aviso; link do WhatsApp só com código e nome do evento', async () => {
      await setup(registration({ pix: manualPix('5583999990000') }));
      expect(el.querySelector('app-pix-qr path')).toBeTruthy();
      expect(el.querySelector<HTMLTextAreaElement>('textarea')?.value).toContain('br.gov.bcb.pix');
      expect(el.textContent).toContain('pix@clube.com.br');
      expect(el.textContent).toContain('CLUBE MX');
      expect(el.textContent).toContain(MANUAL_CODE);
      expect(el.textContent).toContain('Depois de pagar, envie o comprovante. A organização confirma sua inscrição.');
      expect(el.querySelector('[role="status"]')?.textContent).toContain('Aguardando pagamento…');
      const link = [...el.querySelectorAll('a')].find((a) => a.textContent?.trim() === 'Enviar comprovante pelo WhatsApp')!;
      const expected = 'https://wa.me/5583999990000?text=' + encodeURIComponent(`Comprovante da inscrição ${MANUAL_CODE} – Copa Verão de Motocross - Etapa 2`);
      expect(link.getAttribute('href')).toBe(expected);
      expect(link.getAttribute('target')).toBe('_blank');
      expect(link.getAttribute('rel')).toBe('noopener');
      // Nada do piloto na URL: só o código da inscrição e o evento.
      expect(decodeURIComponent(link.getAttribute('href')!)).not.toMatch(/Equipe Exemplo|Honda|27$/);
    });

    it('manual: sem contagem MM:SS (a reserva é de 48 h), só a data limite', async () => {
      await setup(registration({ pix: manualPix('5583999990000') }));
      expect(el.textContent).toMatch(/Reserva válida até [0-9]{2}[/][0-9]{2} às [0-9]{2}:[0-9]{2}/);
      expect(el.textContent).not.toContain('faltam');
    });

    it('número com símbolos e espaços (+55 83 …): o link usa só os dígitos', async () => {
      await setup(registration({ pix: manualPix('+55 83 99999-0000') }));
      const link = [...el.querySelectorAll('a')].find((a) => a.textContent?.includes('WhatsApp'))!;
      expect(link.getAttribute('href')!.startsWith('https://wa.me/5583999990000?text=')).toBe(true);
    });

    it('vencida: continua consultando e muda para "Inscrição confirmada!" quando a secretaria confirma tarde', async () => {
      vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
      const fixture = await setup(registration({ status: 'EXPIRED', pix: null, holdExpiresAt: null }));
      vi.advanceTimersByTime(PAYMENT_POLL_MS);
      TestBed.tick();
      http.expectOne(registrationUrl(ID)).flush(registration({ status: 'CONFIRMED', pix: null, holdExpiresAt: null, paymentReceived: true }));
      await settle();
      await fixture.whenStable();
      expect(el.querySelector('[role="status"]')?.textContent).toContain('Inscrição confirmada!');
    });

    it('sem WhatsApp configurado: sem botão', async () => {
      await setup(registration({ pix: manualPix(null) }));
      expect(el.textContent).toContain(MANUAL_CODE);
      expect([...el.querySelectorAll('a')].some((a) => a.textContent?.includes('WhatsApp'))).toBe(false);
    });

    it('a consulta de status continua e a tela muda para "Inscrição confirmada!" quando a baixa acontece', async () => {
      vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
      const fixture = await setup(registration({ pix: manualPix('5583999990000') }));
      vi.advanceTimersByTime(PAYMENT_POLL_MS);
      TestBed.tick();
      http.expectOne(registrationUrl(ID)).flush(registration({ status: 'CONFIRMED', pix: null, holdExpiresAt: null, paymentReceived: true }));
      await settle();
      await fixture.whenStable();
      expect(el.querySelector('[role="status"]')?.textContent).toContain('Inscrição confirmada!');
      expect(el.textContent).not.toContain('WhatsApp');
    });

    it('renovar com os dados do Pix manual inválidos: mostra a mensagem da API', async () => {
      const fixture = await setup(registration({ status: 'EXPIRED', pix: null, holdExpiresAt: null }));
      button('Gerar novo Pix')!.click();
      await settle();
      http.expectOne(`${registrationUrl(ID)}/pix`).flush(
        { code: 'MANUAL_PIX_INVALID', message: 'Os dados do Pix manual estão incompletos ou inválidos. Fale com a organização do evento.' },
        { status: 409, statusText: 'Conflict' },
      );
      await settle();
      TestBed.tick();
      http.expectOne(registrationUrl(ID)).flush(registration({ status: 'EXPIRED', pix: null, holdExpiresAt: null }));
      await settle();
      await fixture.whenStable();
      expect(el.querySelector('[role="alert"]')?.textContent).toContain('Os dados do Pix manual estão incompletos ou inválidos.');
    });
  });

  it('inscrição de outra pessoa ou inexistente: não encontrada', async () => {
    await setup(null);
    expect(el.textContent).toContain('Inscrição não encontrada.');
  });
});
