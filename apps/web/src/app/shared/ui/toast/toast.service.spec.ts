import { TestBed } from '@angular/core/testing';
import { ToastService } from './toast.service';

describe('ToastService', () => {
  let service: ToastService;

  beforeEach(() => {
    vi.useFakeTimers();
    service = TestBed.inject(ToastService);
  });
  afterEach(() => vi.useRealTimers());

  it('mostra e some sozinho depois de 5 s', () => {
    service.show('Volta registrada');
    expect(service.toasts().map((t) => t.message)).toEqual(['Volta registrada']);
    vi.advanceTimersByTime(4999);
    expect(service.toasts()).toHaveLength(1);
    vi.advanceTimersByTime(1);
    expect(service.toasts()).toHaveLength(0);
  });

  it('mantém no máximo 3 na tela, descartando os mais antigos', () => {
    ['a', 'b', 'c', 'd'].forEach((m) => service.show(m));
    expect(service.toasts().map((t) => t.message)).toEqual(['b', 'c', 'd']);
  });

  it('executa a ação (ex.: Desfazer) e fecha o toast', () => {
    const run = vi.fn();
    const id = service.show('Volta registrada', { action: { label: 'Desfazer', run } });
    service.runAction(id);
    expect(run).toHaveBeenCalledOnce();
    expect(service.toasts()).toHaveLength(0);
  });

  it('fechar manualmente cancela o temporizador', () => {
    const id = service.show('x');
    service.dismiss(id);
    vi.advanceTimersByTime(10_000);
    expect(service.toasts()).toHaveLength(0);
  });

  it('anfitrião local: enquanto uma tela desenha os toasts, hostedLocally fica ligado; a liberação vale uma vez só', () => {
    expect(service.hostedLocally()).toBe(false);
    const releaseA = service.hostLocally();
    const releaseB = service.hostLocally(); // nova tela abriu antes de a anterior fechar (troca de rota)
    releaseA();
    releaseA(); // repetida: não desconta a outra tela
    expect(service.hostedLocally()).toBe(true);
    releaseB();
    expect(service.hostedLocally()).toBe(false);
  });

  it('quando o último anfitrião sai, fecha os toasts que ele mostrou; os de depois da saída seguem normais', () => {
    const release = service.hostLocally();
    service.show('da pista', { action: { label: 'Desfazer', run: vi.fn() } });
    release();
    expect(service.toasts()).toHaveLength(0);
    service.show('do painel');
    expect(service.toasts().map((t) => t.message)).toEqual(['do painel']);
    vi.advanceTimersByTime(5000);
    expect(service.toasts()).toHaveLength(0);
  });

  it('toast já vivo quando a pista abre é desenhado por ela e não é reanunciado pelo outlet global na saída', () => {
    service.show('Há 2 lançamentos ainda não enviados');
    const release = service.hostLocally();
    expect(service.toasts().map((t) => t.message)).toEqual(['Há 2 lançamentos ainda não enviados']);
    release();
    expect(service.toasts()).toHaveLength(0);
  });
});
