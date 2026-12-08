import { HttpTestingController } from '@angular/common/http/testing';
import { type ComponentFixture, TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { provideTestHttp } from '../../../core/auth/session.testing';
import { settle } from '../../organizer/events/events.testing';
import { AccessPage, MISMATCH_MESSAGE } from './access-page';

const TOKEN = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQ';
const URL = `/api/access/${TOKEN}`;
const INVALID = { code: 'ACCESS_LINK_INVALID', message: 'Este link é inválido, já foi usado ou venceu. Peça um novo ao organizador.' };
const referrerTags = () => document.head.querySelectorAll('meta[name="referrer"]');

describe('AccessPage (/acesso/:token)', () => {
  let http: HttpTestingController;
  let fixture: ComponentFixture<AccessPage>;
  let el: HTMLElement;

  async function open() {
    TestBed.configureTestingModule({ providers: [provideTestHttp(), provideRouter([])] });
    http = TestBed.inject(HttpTestingController);
    fixture = TestBed.createComponent(AccessPage);
    fixture.componentRef.setInput('token', TOKEN);
    el = fixture.nativeElement as HTMLElement;
    fixture.detectChanges();
    await settle();
  }
  async function validLink() {
    await open();
    const get = http.expectOne(URL);
    expect(get.request.method).toBe('GET');
    get.flush({ name: 'Paulo Ribeiro', email: 'secretaria@mxpro.test' });
    await settle();
    await fixture.whenStable();
  }
  const field = (label: string) =>
    Array.from(el.querySelectorAll('ui-form-field')).find((f) => f.querySelector('label')?.textContent?.includes(label))!;
  const type = (label: string, value: string) => {
    const input = field(label).querySelector('input')!;
    input.value = value;
    input.dispatchEvent(new Event('input'));
  };
  const submitButton = () => el.querySelector<HTMLButtonElement>('button[type="submit"]')!;
  async function submit() {
    submitButton().click();
    await settle();
    await fixture.whenStable();
  }

  afterEach(() => {
    fixture.destroy();
  });

  it('link válido mostra o nome, o e-mail e o formulário', async () => {
    await validLink();
    expect(el.textContent).toContain('Olá, Paulo Ribeiro');
    expect(el.textContent).toContain('secretaria@mxpro.test');
    expect(submitButton().textContent?.trim()).toBe('Criar senha');
  });

  it('link inválido (404) mostra a mensagem da API e esconde o formulário', async () => {
    await open();
    http.expectOne(URL).flush(INVALID, { status: 404, statusText: 'Not Found' });
    await settle();
    await fixture.whenStable();
    expect(el.querySelector('[role="alert"]')?.textContent?.trim()).toBe(INVALID.message);
    expect(el.querySelector('form')).toBeNull();
  });

  it('erro 5xx no GET mostra "Não foi possível carregar agora." e Tentar de novo recarrega', async () => {
    await open();
    http.expectOne(URL).flush({ code: 'INTERNAL', message: 'Erro.' }, { status: 500, statusText: 'Server Error' });
    await settle();
    await fixture.whenStable();
    expect(el.textContent).toContain('Não foi possível carregar agora.');
    expect(el.textContent).not.toContain('Link indisponível');
    const retry = Array.from(el.querySelectorAll('button')).find((b) => b.textContent?.trim() === 'Tentar de novo')!;
    retry.click();
    await settle();
    http.expectOne(URL).flush({ name: 'Paulo Ribeiro', email: 'secretaria@mxpro.test' });
    await settle();
    await fixture.whenStable();
    expect(el.textContent).toContain('Olá, Paulo Ribeiro');
  });

  it('põe <meta name="referrer" content="no-referrer"> enquanto a página existe e remove ao sair', async () => {
    expect(referrerTags()).toHaveLength(0);
    await validLink();
    expect(referrerTags()).toHaveLength(1);
    expect(referrerTags()[0]!.getAttribute('content')).toBe('no-referrer');
    const tag = referrerTags()[0]!;
    fixture.destroy();
    expect(tag.getAttribute('content')).toBe('strict-origin-when-cross-origin');
    expect(referrerTags()).toHaveLength(0);
  });

  it('senhas diferentes bloqueiam o envio e mostram o erro', async () => {
    await validLink();
    type('Senha', 'senha-bem-forte');
    type('Confirmar senha', 'outra-senha-forte');
    await fixture.whenStable();
    await submit();
    http.expectNone((r) => r.method === 'POST');
    expect(field('Confirmar senha').querySelector('p.text-danger-text')?.textContent?.trim()).toBe(MISMATCH_MESSAGE);
  });

  it('senha curta bloqueia o envio com a regra do schema compartilhado', async () => {
    await validLink();
    type('Senha', 'curta');
    type('Confirmar senha', 'curta');
    await fixture.whenStable();
    await submit();
    http.expectNone((r) => r.method === 'POST');
    expect(field('Senha').querySelector('p.text-danger-text')?.textContent?.trim()).toBe('Use pelo menos 8 caracteres na senha.');
  });

  it('desabilita o botão enquanto envia e mostra o sucesso com link para /entrar', async () => {
    await validLink();
    type('Senha', 'senha-bem-forte');
    type('Confirmar senha', 'senha-bem-forte');
    await fixture.whenStable();
    submitButton().click();
    await settle();
    const post = http.expectOne((r) => r.method === 'POST' && r.url === URL);
    expect(post.request.body).toEqual({ password: 'senha-bem-forte' });
    await fixture.whenStable();
    expect(submitButton().disabled).toBe(true);
    post.flush(null, { status: 204, statusText: 'No Content' });
    await settle();
    await fixture.whenStable();
    expect(el.textContent).toContain('Senha criada. Agora é só entrar.');
    expect(el.querySelector('a')!.getAttribute('href')).toBe('/entrar');
    expect(el.querySelector('form')).toBeNull();
  });

  it('link que venceu no meio do caminho (404 no POST) troca o formulário pela mensagem', async () => {
    await validLink();
    type('Senha', 'senha-bem-forte');
    type('Confirmar senha', 'senha-bem-forte');
    await fixture.whenStable();
    submitButton().click();
    await settle();
    http.expectOne((r) => r.method === 'POST').flush(INVALID, { status: 404, statusText: 'Not Found' });
    await settle();
    await fixture.whenStable();
    expect(el.querySelector('[role="alert"]')?.textContent?.trim()).toBe(INVALID.message);
    expect(el.querySelector('form')).toBeNull();
  });

  it('erro de validação da API aparece junto do campo da senha', async () => {
    await validLink();
    type('Senha', 'senha-bem-forte');
    type('Confirmar senha', 'senha-bem-forte');
    await fixture.whenStable();
    submitButton().click();
    await settle();
    http.expectOne((r) => r.method === 'POST').flush(
      { code: 'VALIDATION_ERROR', message: 'Dados inválidos.', details: [{ field: 'password', message: 'Senha longa demais.' }] },
      { status: 400, statusText: 'Bad Request' },
    );
    await settle();
    await fixture.whenStable();
    expect(field('Senha').querySelector('p.text-danger-text')?.textContent?.trim()).toBe('Senha longa demais.');
  });
});
