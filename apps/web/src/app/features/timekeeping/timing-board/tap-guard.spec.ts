import { TapGuard } from './tap-guard';

describe('TapGuard (botões da faixa de avisos)', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('sem mudança, o toque vale', () => {
    expect(new TapGuard().settled()).toBe(true);
  });

  it('ignora o toque por 500 ms depois de a faixa mudar; cada mudança reinicia a contagem', () => {
    const guard = new TapGuard();
    guard.changed();
    expect(guard.settled()).toBe(false);
    vi.advanceTimersByTime(499);
    expect(guard.settled()).toBe(false);
    guard.changed(); // outro aviso entrou: conta de novo
    vi.advanceTimersByTime(499);
    expect(guard.settled()).toBe(false);
    vi.advanceTimersByTime(1);
    expect(guard.settled()).toBe(true);
  });
});
