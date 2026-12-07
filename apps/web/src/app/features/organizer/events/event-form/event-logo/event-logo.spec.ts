import { HttpTestingController } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { EVENT_LOGO_ERROR_MESSAGE } from '@mxpro/shared';
import { OFFLINE_MESSAGE } from '../../../../../core/http/api-problem';
import { provideTestHttp } from '../../../../../core/auth/session.testing';
import { ToastService } from '../../../../../shared/ui/toast/toast.service';
import { eventLogoUrl } from '../../events-api';
import { eventDto, settle } from '../../events.testing';
import { EventLogo, SHRINK_IMAGE } from './event-logo';

const EVENT = eventDto();
const LOGO_URL = eventLogoUrl(EVENT.id);

describe('EventLogo (bloco "Logo do evento")', () => {
  let http: HttpTestingController;
  let toasts: ToastService;
  let el: HTMLElement;
  let changed: number;

  beforeAll(() => {
    // jsdom não implementa o <dialog> modal.
    HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) {
      this.open = true;
    };
    HTMLDialogElement.prototype.close ??= function (this: HTMLDialogElement) {
      this.open = false;
    };
  });

  async function setup({ editable = true, logoVersion = null as string | null, shrink = undefined as ((f: Blob) => Promise<never>) | undefined } = {}) {
    TestBed.configureTestingModule({
      providers: [
        provideTestHttp(),
        { provide: SHRINK_IMAGE, useValue: shrink ?? (async () => ({ contentType: 'image/png', dataBase64: 'QUJD' })) },
      ],
    });
    http = TestBed.inject(HttpTestingController);
    toasts = TestBed.inject(ToastService);
    const fixture = TestBed.createComponent(EventLogo);
    fixture.componentRef.setInput('eventId', EVENT.id);
    fixture.componentRef.setInput('eventName', EVENT.name);
    fixture.componentRef.setInput('logoVersion', logoVersion);
    fixture.componentRef.setInput('editable', editable);
    changed = 0;
    fixture.componentInstance.changed.subscribe(() => (changed += 1));
    await fixture.whenStable();
    el = fixture.nativeElement as HTMLElement;
    // Só os botões do bloco (o diálogo de confirmação tem o próprio "Remover logo", mesmo fechado).
    const button = (text: string) =>
      Array.from(el.querySelectorAll('button')).find((b) => !b.closest('dialog') && b.textContent?.trim() === text);
    /** Simula escolher um arquivo: o input de arquivo só aceita `files` por defineProperty. */
    const pick = async (file: File) => {
      const input = el.querySelector<HTMLInputElement>('input[type="file"]')!;
      Object.defineProperty(input, 'files', { value: [file], configurable: true });
      input.dispatchEvent(new Event('change'));
      await settle();
      await fixture.whenStable();
    };
    return { fixture, button, pick };
  }

  afterEach(() => http.verify());

  it('sem logo: mostra "Sem logo" e nenhuma imagem', async () => {
    await setup();
    expect(el.querySelector('img')).toBeNull();
    expect(el.textContent).toContain('Sem logo');
  });

  it('com logo: prévia com ?v= e alt com o nome do evento', async () => {
    await setup({ logoVersion: 'abc123' });
    const img = el.querySelector('img')!;
    expect(img.getAttribute('src')).toBe(`${LOGO_URL}?v=abc123`);
    expect(img.getAttribute('alt')).toBe(`Logo do ${EVENT.name}`);
  });

  it('só o organizador (editable) vê os botões; "Remover logo" só com logo', async () => {
    const readOnly = await setup({ editable: false, logoVersion: 'abc123' });
    expect(readOnly.button('Enviar logo')).toBeUndefined();
    expect(readOnly.button('Remover logo')).toBeUndefined();
    expect(el.querySelector('input[type="file"]')).toBeNull();
    TestBed.resetTestingModule();
    const noLogo = await setup();
    expect(noLogo.button('Enviar logo')).toBeDefined();
    expect(noLogo.button('Remover logo')).toBeUndefined();
    expect(el.querySelector('input[type="file"]')!.getAttribute('accept')).toBe('image/png,image/jpeg,image/webp');
  });

  it('enviar: faz PUT com o resultado da redução, mostra "Logo atualizada" e avisa o pai', async () => {
    const { pick } = await setup();
    await pick(new File(['x'], 'logo.png', { type: 'image/png' }));
    const req = http.expectOne({ method: 'PUT', url: LOGO_URL });
    expect(req.request.body).toEqual({ contentType: 'image/png', dataBase64: 'QUJD' });
    req.flush({ logoVersion: 'novaversao0001' });
    await settle();
    expect(toasts.toasts().map((t) => t.message)).toContain('Logo atualizada');
    expect(changed).toBe(1);
  });

  it('arquivo que não é imagem: mostra o erro e não chama a API', async () => {
    // Sem SHRINK_IMAGE falso: usa o redutor real, que recusa pelo tipo antes de mexer no canvas.
    TestBed.configureTestingModule({ providers: [provideTestHttp()] });
    http = TestBed.inject(HttpTestingController);
    toasts = TestBed.inject(ToastService);
    const fixture = TestBed.createComponent(EventLogo);
    fixture.componentRef.setInput('eventId', EVENT.id);
    fixture.componentRef.setInput('eventName', EVENT.name);
    fixture.componentRef.setInput('editable', true);
    await fixture.whenStable();
    const input = (fixture.nativeElement as HTMLElement).querySelector<HTMLInputElement>('input[type="file"]')!;
    Object.defineProperty(input, 'files', { value: [new File(['<svg/>'], 'logo.svg', { type: 'image/svg+xml' })], configurable: true });
    input.dispatchEvent(new Event('change'));
    await settle();
    http.expectNone(LOGO_URL);
    const toast = toasts.toasts().at(-1)!;
    expect(toast.message).toBe(EVENT_LOGO_ERROR_MESSAGE);
    expect(toast.tone).toBe('danger');
  });

  it('falha de rede no envio: mostra a mensagem de sem conexão e não avisa o pai', async () => {
    const { pick } = await setup();
    await pick(new File(['x'], 'logo.png', { type: 'image/png' }));
    http.expectOne({ method: 'PUT', url: LOGO_URL }).error(new ProgressEvent('error'));
    await settle();
    expect(toasts.toasts().at(-1)).toMatchObject({ message: OFFLINE_MESSAGE, tone: 'danger' });
    expect(changed).toBe(0);
  });

  it('depois do PUT a prévia já usa a versão devolvida, mesmo antes de o pai recarregar; remover volta a "Sem logo"', async () => {
    const { pick, button, fixture } = await setup();
    await pick(new File(['x'], 'logo.png', { type: 'image/png' }));
    http.expectOne({ method: 'PUT', url: LOGO_URL }).flush({ logoVersion: 'novaversao0001' });
    await settle();
    await fixture.whenStable();
    expect(el.querySelector('img')?.getAttribute('src')).toBe(`${LOGO_URL}?v=novaversao0001`);
    button('Remover logo')!.click();
    await fixture.whenStable();
    Array.from(el.querySelectorAll('dialog button')).find((b) => b.getAttribute('type') === 'submit')!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    await settle();
    http.expectOne({ method: 'DELETE', url: LOGO_URL }).flush(null, { status: 204, statusText: 'No Content' });
    await settle();
    await fixture.whenStable();
    expect(el.querySelector('img')).toBeNull();
  });

  it('erro da API no envio: mostra a mensagem dela', async () => {
    const { pick } = await setup();
    await pick(new File(['x'], 'logo.png', { type: 'image/png' }));
    http
      .expectOne({ method: 'PUT', url: LOGO_URL })
      .flush({ code: 'INVALID_LOGO', message: EVENT_LOGO_ERROR_MESSAGE }, { status: 400, statusText: 'Bad Request' });
    await settle();
    expect(toasts.toasts().at(-1)?.message).toBe(EVENT_LOGO_ERROR_MESSAGE);
    expect(changed).toBe(0);
  });

  it('remover: pede confirmação, só então chama DELETE e mostra "Logo removida"', async () => {
    const { button, fixture } = await setup({ logoVersion: 'abc123' });
    button('Remover logo')!.click();
    await fixture.whenStable();
    http.expectNone({ method: 'DELETE', url: LOGO_URL });
    const dialog = el.querySelector('dialog')!;
    expect(dialog.open).toBe(true);
    expect(dialog.querySelector('h2')?.textContent).toBe('Remover a logo?');
    Array.from(dialog.querySelectorAll('button')).find((b) => b.getAttribute('type') === 'submit')!.click();
    await settle();
    http.expectOne({ method: 'DELETE', url: LOGO_URL }).flush(null, { status: 204, statusText: 'No Content' });
    await settle();
    expect(toasts.toasts().map((t) => t.message)).toContain('Logo removida');
    expect(changed).toBe(1);
  });
});
