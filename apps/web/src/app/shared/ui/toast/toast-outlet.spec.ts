import { TestBed } from '@angular/core/testing';
import { ToastOutlet } from './toast-outlet';
import { ToastService } from './toast.service';

describe('ToastOutlet', () => {
  it('desenha os toasts; com anfitrião local fica vazio (a região aria-live continua) e volta ao liberar (sem reanunciar o que a tela já mostrou)', async () => {
    const service = TestBed.inject(ToastService);
    const fixture = TestBed.createComponent(ToastOutlet);
    const el = fixture.nativeElement as HTMLElement;
    const run = vi.fn();
    service.show('Volta registrada', { action: { label: 'Desfazer', run } });
    await fixture.whenStable();
    expect(el.querySelectorAll('ui-toast-card')).toHaveLength(1);

    const release = service.hostLocally();
    await fixture.whenStable();
    expect(el.querySelector('ui-toast-card')).toBeNull();
    expect(el.querySelector('[aria-live="polite"]')).not.toBeNull();

    // O aviso já vivo foi desenhado pela tela que abriu: fecha com ela (não é anunciado de novo aqui).
    release();
    await fixture.whenStable();
    expect(el.querySelector('ui-toast-card')).toBeNull();

    service.show('Volta registrada', { action: { label: 'Desfazer', run } });
    await fixture.whenStable();
    const card = el.querySelector('ui-toast-card')!;
    expect(card.textContent).toContain('Volta registrada');
    Array.from(card.querySelectorAll('button'))
      .find((b) => b.textContent?.trim() === 'Desfazer')!
      .click();
    expect(run).toHaveBeenCalledOnce();
    expect(service.toasts()).toHaveLength(0);
  });
});
