import { HttpTestingController, type TestRequest } from '@angular/common/http/testing';
import { ChangeDetectionStrategy, Component, input } from '@angular/core';
import { type ComponentFixture, TestBed } from '@angular/core/testing';
import { provideTestHttp } from '../../../core/auth/session.testing';
import { LiveBoard } from '../live-board/live-board';
import { SCREENS_PUBLIC_URL } from './screen-api';
import { PAIRED_POLL_MS, PENDING_POLL_MS, SCREEN_RETRY_MS, SCREEN_TOKEN_KEY, ScreenPage } from './screen-page';

/** Telão de mentira: o teste só confere com que evento/categoria a tela abriu o telão. */
@Component({ selector: 'app-live-board', template: '', changeDetection: ChangeDetectionStrategy.OnPush })
class FakeBoard {
  readonly eventId = input.required<string>();
  readonly categoria = input<string>();
}

const TOKEN = 'a'.repeat(43);

describe('ScreenPage (/telao com código de pareamento)', () => {
  let http: HttpTestingController;
  let fixture: ComponentFixture<ScreenPage>;
  let el: HTMLElement;

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    localStorage.clear();
    TestBed.configureTestingModule({ providers: [provideTestHttp()] });
    TestBed.overrideComponent(ScreenPage, { remove: { imports: [LiveBoard] }, add: { imports: [FakeBoard] } });
    http = TestBed.inject(HttpTestingController);
  });
  afterEach(() => {
    fixture?.destroy();
    vi.useRealTimers();
  });

  /** Deixa as promessas andarem e redesenha a tela. */
  async function step(ms = 0) {
    await vi.advanceTimersByTimeAsync(ms);
    fixture.detectChanges();
  }
  function start() {
    fixture = TestBed.createComponent(ScreenPage);
    el = fixture.nativeElement as HTMLElement;
    fixture.detectChanges();
  }
  const text = () => el.textContent?.replace(/\s+/g, ' ').trim() ?? '';
  const board = () => {
    const node = fixture.debugElement.query((d) => d.componentInstance instanceof FakeBoard);
    return node ? (node.componentInstance as FakeBoard) : null;
  };
  const poll = (): TestRequest => {
    const req = http.expectOne(`${SCREENS_PUBLIC_URL}/me`);
    expect(req.request.headers.get('x-screen-token')).toBe(TOKEN);
    return req;
  };

  it('primeira vez: pede um código, guarda o token na TV e mostra o código grande', async () => {
    start();
    const req = http.expectOne(SCREENS_PUBLIC_URL);
    expect(req.request.method).toBe('POST');
    req.flush({ token: TOKEN, code: '4827', expiresAt: '2099-03-13T12:10:00.000Z' });
    await step();
    expect(localStorage.getItem(SCREEN_TOKEN_KEY)).toBe(TOKEN);
    expect(el.querySelector('[data-testid="screen-code"]')?.textContent).toBe('4827');
    expect(text()).toContain('abra Telões → Conectar TV e digite este código');
  });

  it('conectada no painel: troca o código pelo telão escolhido em até 2 s', async () => {
    start();
    http.expectOne(SCREENS_PUBLIC_URL).flush({ token: TOKEN, code: '4827', expiresAt: '2099-03-13T12:10:00.000Z' });
    await step(PENDING_POLL_MS);
    poll().flush({ status: 'PENDING', code: '4827', expiresAt: '2099-03-13T12:10:00.000Z' });
    await step(PENDING_POLL_MS);
    poll().flush({ status: 'PAIRED', name: 'TV da largada', eventId: 'ev-1', categoryId: 'cat-mx2' });
    await step();
    expect(board()?.eventId()).toBe('ev-1');
    expect(board()?.categoria()).toBe('cat-mx2');
  });

  it('TV já conectada: abre direto o telão e segue o que o painel trocar, sem recriar à toa', async () => {
    localStorage.setItem(SCREEN_TOKEN_KEY, TOKEN);
    start();
    poll().flush({ status: 'PAIRED', name: 'TV', eventId: 'ev-1', categoryId: null });
    await step();
    const first = board();
    expect(first?.categoria()).toBeUndefined();

    await step(PAIRED_POLL_MS);
    poll().flush({ status: 'PAIRED', name: 'TV', eventId: 'ev-1', categoryId: null });
    await step();
    expect(board()).toBe(first); // nada mudou: o mesmo telão continua na tela

    await step(PAIRED_POLL_MS);
    poll().flush({ status: 'PAIRED', name: 'TV', eventId: 'ev-2', categoryId: 'cat-mx1' });
    await step();
    expect(board()).not.toBe(first);
    expect(board()?.eventId()).toBe('ev-2');
    expect(board()?.categoria()).toBe('cat-mx1');
  });

  it('desconectada no painel (404): esquece o token e mostra um código novo', async () => {
    localStorage.setItem(SCREEN_TOKEN_KEY, TOKEN);
    start();
    poll().flush({ code: 'SCREEN_NOT_FOUND', message: 'x' }, { status: 404, statusText: 'Not Found' });
    await step();
    expect(localStorage.getItem(SCREEN_TOKEN_KEY)).toBeNull();
    http.expectOne(SCREENS_PUBLIC_URL).flush({ token: 'b'.repeat(43), code: '0391', expiresAt: '2099-03-13T12:10:00.000Z' });
    await step();
    expect(el.querySelector('[data-testid="screen-code"]')?.textContent).toBe('0391');
  });

  it('conectada sem evento: diz o nome da TV e onde escolher o evento', async () => {
    localStorage.setItem(SCREEN_TOKEN_KEY, TOKEN);
    start();
    poll().flush({ status: 'PAIRED', name: 'TV do box', eventId: null, categoryId: null });
    await step();
    expect(board()).toBeNull();
    expect(text()).toContain('TV do box está conectada, mas sem evento.');
  });

  it('sem internet: avisa e tenta de novo; com o telão na tela, uma falha não tira o telão', async () => {
    localStorage.setItem(SCREEN_TOKEN_KEY, TOKEN);
    start();
    poll().error(new ProgressEvent('error'));
    await step();
    expect(text()).toContain('Não foi possível conectar. Tentando de novo…');
    await step(SCREEN_RETRY_MS);
    poll().flush({ status: 'PAIRED', name: 'TV', eventId: 'ev-1', categoryId: null });
    await step();
    expect(board()?.eventId()).toBe('ev-1');

    await step(PAIRED_POLL_MS);
    poll().error(new ProgressEvent('error'));
    await step();
    expect(board()?.eventId()).toBe('ev-1');
  });
});
