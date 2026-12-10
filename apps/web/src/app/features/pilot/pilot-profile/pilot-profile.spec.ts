import { HttpTestingController } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { ME_URL } from '../../../core/auth/session.service';
import { provideTestHttp, sessionResponse, signInAs } from '../../../core/auth/session.testing';
import { ToastService } from '../../../shared/ui/toast/toast.service';
import { settle } from '../../organizer/events/events.testing';
import { PASSWORD_URL, PROFILE_URL } from '../pilot-api';
import { PilotProfile } from './pilot-profile';

const PROFILE = { name: 'Rafael Menezes', email: 'rafael@mxpro.test', whatsapp: '5583999990000' };

describe('PilotProfile (/piloto/perfil)', () => {
  let http: HttpTestingController;
  let el: HTMLElement;

  async function setup(profile: object = PROFILE) {
    TestBed.configureTestingModule({ providers: [provideRouter([]), provideTestHttp()] });
    http = TestBed.inject(HttpTestingController);
    await signInAs('PILOT');
    const fixture = TestBed.createComponent(PilotProfile);
    fixture.detectChanges();
    await settle();
    http.expectOne(PROFILE_URL).flush(profile);
    await settle();
    await fixture.whenStable();
    el = fixture.nativeElement as HTMLElement;
    return fixture;
  }

  const field = (label: string) =>
    [...el.querySelectorAll('ui-form-field')].find((f) => f.querySelector('label')?.textContent?.trim().startsWith(label))!.querySelector('input')!;
  const type = (label: string, value: string) => {
    const input = field(label);
    input.value = value;
    input.dispatchEvent(new Event('input'));
  };
  const button = (text: string) => [...el.querySelectorAll('button')].find((b) => b.textContent?.includes(text))!;
  const toasts = () => TestBed.inject(ToastService).toasts().map((t) => t.message);

  it('mostra o e-mail de acesso e os dados salvos, com o WhatsApp formatado', async () => {
    await setup();
    expect(el.textContent).toContain('rafael@mxpro.test');
    expect(field('Nome completo').value).toBe('Rafael Menezes');
    expect(field('WhatsApp').value).toBe('(83) 99999-0000');
  });

  it('salvar dados: envia nome e WhatsApp, atualiza a sessão e avisa', async () => {
    const fixture = await setup();
    type('WhatsApp', '83 98888-1111');
    button('Salvar dados').click();
    await settle();
    const req = http.expectOne(PROFILE_URL);
    expect(req.request.method).toBe('PATCH');
    expect(req.request.body).toEqual({ name: 'Rafael Menezes', whatsapp: '83 98888-1111' });
    req.flush({ ...PROFILE, whatsapp: '5583988881111' });
    await settle();
    http.expectOne(ME_URL).flush(sessionResponse('PILOT'));
    await settle();
    await fixture.whenStable();
    expect(toasts()).toContain('Dados salvos.');
    expect(field('WhatsApp').value).toBe('(83) 98888-1111');
  });

  it('WhatsApp inválido: avisa no campo e não envia', async () => {
    const fixture = await setup();
    type('WhatsApp', '9999');
    button('Salvar dados').click();
    await settle();
    await fixture.whenStable();
    http.expectNone(PROFILE_URL);
    expect(el.textContent).toContain('Informe o WhatsApp com DDD, ex.: (83) 99999-0000.');
  });

  it('piloto sem WhatsApp ainda: campo vazio para preencher', async () => {
    await setup({ ...PROFILE, whatsapp: null });
    expect(field('WhatsApp').value).toBe('');
  });

  it('trocar senha: confere a repetição; senha atual errada aparece no campo; sucesso limpa e avisa', async () => {
    const fixture = await setup();
    type('Senha atual', 'senha-antiga-1');
    type('Senha nova', 'senha-nova-456');
    type('Repita a senha nova', 'outra-coisa-789');
    button('Trocar senha').click();
    await settle();
    await fixture.whenStable();
    http.expectNone(PASSWORD_URL);
    expect(el.textContent).toContain('As senhas não conferem.');

    type('Repita a senha nova', 'senha-nova-456');
    button('Trocar senha').click();
    await settle();
    const wrong = http.expectOne(PASSWORD_URL);
    expect(wrong.request.body).toEqual({ currentPassword: 'senha-antiga-1', newPassword: 'senha-nova-456' });
    wrong.flush(
      { code: 'VALIDATION_ERROR', message: 'Dados inválidos.', details: [{ field: 'currentPassword', message: 'Senha atual incorreta.' }] },
      { status: 400, statusText: 'Bad Request' },
    );
    await settle();
    await fixture.whenStable();
    expect(el.textContent).toContain('Senha atual incorreta.');

    type('Senha atual', 'senha-certa-1');
    button('Trocar senha').click();
    await settle();
    http.expectOne(PASSWORD_URL).flush(null, { status: 204, statusText: 'No Content' });
    await settle();
    await fixture.whenStable();
    expect(toasts()).toContain('Senha trocada.');
    expect(field('Senha atual').value).toBe('');
    expect(field('Senha nova').value).toBe('');
  });
});
