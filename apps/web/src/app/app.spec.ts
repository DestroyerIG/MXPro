import { HttpTestingController } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { Router, provideRouter, withComponentInputBinding } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import type { Role } from '@mxpro/shared';
import { routes } from './app.routes';
import { ME_URL } from './core/auth/session.service';
import { provideTestHttp, signInAs } from './core/auth/session.testing';

const settle = () => new Promise((resolve) => setTimeout(resolve));

describe('Rotas do app', () => {
  beforeEach(() => {
    localStorage.clear();
    TestBed.configureTestingModule({ providers: [provideRouter(routes, withComponentInputBinding()), provideTestHttp()] });
  });

  async function open(url: string) {
    const harness = await RouterTestingHarness.create();
    await harness.navigateByUrl(url);
    return { harness, url: TestBed.inject(Router).url, root: harness.fixture.nativeElement as HTMLElement };
  }

  it.each<[Role, string, string]>([
    ['ORGANIZER', '/painel', 'app-event-dashboard'],
    ['SECRETARY', '/painel', 'app-event-dashboard'],
    ['TIMEKEEPER', '/cronometragem', 'app-heat-picker'],
    ['PILOT', '/piloto', 'app-pilot-summary'],
  ])('raiz (/) leva %s para a área dele (%s)', async (role, expected, selector) => {
    await signInAs(role);
    const { url, root } = await open('/');
    expect(url).toBe(expected);
    expect(root.querySelector(selector)).not.toBeNull();
  });

  it('sem login, a raiz abre a tela de login', async () => {
    const navigation = open('/');
    await settle(); // o router consulta o guard um tique depois
    TestBed.inject(HttpTestingController).expectOne(ME_URL).flush({ code: 'UNAUTHENTICATED', message: 'x' }, { status: 401, statusText: 'Unauthorized' });
    const { url, root } = await navigation;
    expect(url).toBe('/entrar');
    expect(root.querySelector('h1')?.textContent).toContain('Entrar');
  });

  it('sem login, área protegida manda ao login guardando o endereço para voltar', async () => {
    const navigation = open('/painel/inscricoes');
    await settle(); // o router consulta o guard um tique depois
    TestBed.inject(HttpTestingController).expectOne(ME_URL).flush(null, { status: 401, statusText: 'Unauthorized' });
    expect((await navigation).url).toBe('/entrar?voltar=%2Fpainel%2Finscricoes');
  });

  it('perfil sem acesso à área é levado para a área dele (cronometrista em /painel)', async () => {
    await signInAs('TIMEKEEPER');
    expect((await open('/painel')).url).toBe('/cronometragem');
  });

  it('secretaria não abre a cronometragem', async () => {
    await signInAs('SECRETARY');
    expect((await open('/cronometragem')).url).toBe('/painel');
  });

  it('quem já está logado e abre /entrar vai direto para a sua área', async () => {
    await signInAs('ORGANIZER');
    expect((await open('/entrar')).url).toBe('/painel');
  });

  it('carrega a área /cronometragem sob demanda', async () => {
    await signInAs('TIMEKEEPER');
    expect((await open('/cronometragem')).root.textContent).toContain('Cronometrista: Ana Souza');
  });

  it('carrega a área /ao-vivo sob demanda, sem consultar a sessão', async () => {
    const navigation = open('/ao-vivo');
    const http = TestBed.inject(HttpTestingController);
    // A área é baixada sob demanda; só depois o guard pergunta o evento atual.
    (await vi.waitFor(() => http.expectOne('/api/public/live/current'))).flush({ eventId: null });
    expect((await navigation).root.textContent).toContain('Nenhuma prova ao vivo agora');
    http.expectNone(ME_URL);
  });

  it('link curto /telao abre o telão do evento atual', async () => {
    const navigation = open('/telao');
    const http = TestBed.inject(HttpTestingController);
    (await vi.waitFor(() => http.expectOne('/api/public/live/current'))).flush({ eventId: null });
    expect((await navigation).url).toBe('/ao-vivo/telao');
  });

  it('link curto /telao/<categoria> leva a categoria junto até o telão do evento', async () => {
    const navigation = open('/telao/mx2');
    const http = TestBed.inject(HttpTestingController);
    (await vi.waitFor(() => http.expectOne('/api/public/live/current'))).flush({ eventId: 'ev-1' });
    expect((await navigation).url).toBe('/ao-vivo/ev-1/telao?categoria=mx2');
  });

  it('mostra a página 404 em endereço desconhecido', async () => {
    expect((await open('/nao-existe')).root.textContent).toContain('Página não encontrada');
  });
});
