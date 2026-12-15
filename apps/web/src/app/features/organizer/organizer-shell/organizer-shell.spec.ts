import { HttpTestingController } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { Router, provideRouter, withComponentInputBinding } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import { routes } from '../../../app.routes';
import { LOGOUT_URL } from '../../../core/auth/session.service';
import { provideTestHttp, signInAs } from '../../../core/auth/session.testing';

describe('OrganizerShell (layout do painel)', () => {
  beforeEach(async () => {
    localStorage.clear();
    TestBed.configureTestingModule({ providers: [provideRouter(routes, withComponentInputBinding()), provideTestHttp()] });
    await signInAs('ORGANIZER');
  });

  async function open(url: string) {
    const harness = await RouterTestingHarness.create();
    await harness.navigateByUrl(url);
    // /painel abre o painel do evento, que busca a lista de eventos: responde vazio (o foco aqui é o menu).
    await new Promise((resolve) => setTimeout(resolve));
    TestBed.inject(HttpTestingController).match('/api/events').forEach((r) => r.flush({ events: [] }));
    // /painel/equipe busca a lista da equipe: vazia também (a página tem teste próprio).
    TestBed.inject(HttpTestingController).match((r) => r.url === '/api/users').forEach((r) => r.flush({ users: [] }));
    await harness.fixture.whenStable();
    const root = harness.routeNativeElement as HTMLElement;
    const links = Array.from(root.querySelectorAll<HTMLAnchorElement>('nav[aria-label="Menu do organizador"] a'));
    return { harness, root, links };
  }

  it('mostra os 11 itens do menu na ordem do escopo', async () => {
    const { links } = await open('/painel');
    expect(links.map((a) => a.textContent?.trim())).toEqual([
      'Painel', 'Eventos', 'Categorias', 'Inscrições', 'Cronometragem',
      'Resultados', 'Telões', 'Campeonato', 'Financeiro', 'Equipe', 'Configurações',
    ]);
  });

  it('marca só o item da página atual com aria-current="page"', async () => {
    const { links } = await open('/painel');
    expect(links.filter((a) => a.getAttribute('aria-current') === 'page').map((a) => a.textContent?.trim())).toEqual([
      'Painel',
    ]);
  });

  it('a página da Equipe abre e o menu acompanha', async () => {
    const { root, links } = await open('/painel/equipe');
    expect(root.querySelector('h1')?.textContent).toContain('Equipe');
    expect(links.find((a) => a.getAttribute('aria-current') === 'page')?.textContent?.trim()).toBe('Equipe');
  });

  it('links apontam para /painel/<área>', async () => {
    const { links } = await open('/painel');
    expect(links.map((a) => a.getAttribute('href'))).toEqual([
      '/painel', '/painel/eventos', '/painel/categorias', '/painel/inscricoes', '/painel/cronometragem',
      '/painel/resultados', '/painel/teloes', '/painel/campeonato', '/painel/financeiro', '/painel/equipe', '/painel/configuracoes',
    ]);
  });

  it('botão Menu abre e Esc fecha a gaveta (aria-expanded acompanha)', async () => {
    const { harness, root } = await open('/painel');
    const button = root.querySelector<HTMLButtonElement>('button[aria-controls="menu-lateral"]')!;
    expect(button.getAttribute('aria-expanded')).toBe('false');

    button.click();
    await harness.fixture.whenStable();
    expect(button.getAttribute('aria-expanded')).toBe('true');

    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    await harness.fixture.whenStable();
    expect(button.getAttribute('aria-expanded')).toBe('false');
  });

  it('mostra o logo da marca padrão (MX + PRO)', async () => {
    const { root } = await open('/painel');
    expect(root.querySelector('app-brand-logo')?.textContent?.replace(/\s/g, '')).toBe('RDCronometragem');
  });

  it('mostra quem está logado e o perfil', async () => {
    const { root } = await open('/painel');
    expect(root.querySelector('aside')?.textContent).toContain('Marina Duarte');
    expect(root.querySelector('aside')?.textContent).toContain('Organizador');
  });

  it('Sair encerra a sessão na API, esquece o usuário e abre o login', async () => {
    const { harness, root } = await open('/painel');
    const sair = Array.from(root.querySelectorAll('button')).find((b) => b.textContent?.trim() === 'Sair')!;
    sair.click();
    const req = TestBed.inject(HttpTestingController).expectOne(LOGOUT_URL);
    expect(req.request.method).toBe('POST');
    req.flush(null, { status: 204, statusText: 'No Content' });
    await harness.fixture.whenStable();
    expect(TestBed.inject(Router).url).toBe('/entrar');
    expect(localStorage.getItem('mxpro.session-user')).toBeNull();
  });
});

describe('OrganizerShell: menu por perfil', () => {
  it('secretaria não vê os itens Equipe e Configurações', async () => {
    localStorage.clear();
    TestBed.configureTestingModule({ providers: [provideRouter(routes, withComponentInputBinding()), provideTestHttp()] });
    await signInAs('SECRETARY');
    const harness = await RouterTestingHarness.create();
    await harness.navigateByUrl('/painel');
    await new Promise((resolve) => setTimeout(resolve));
    TestBed.inject(HttpTestingController).match('/api/events').forEach((r) => r.flush({ events: [] }));
    await harness.fixture.whenStable();
    const root = harness.routeNativeElement as HTMLElement;
    const labels = Array.from(root.querySelectorAll('nav[aria-label="Menu do organizador"] a')).map((a) => a.textContent?.trim());
    expect(labels).toContain('Financeiro');
    expect(labels).not.toContain('Equipe');
    expect(labels).not.toContain('Configurações');
  });
});
