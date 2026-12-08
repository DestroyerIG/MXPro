import { ChangeDetectionStrategy, Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ToastCard } from './toast-card';
import { ToastService, type Toast } from './toast.service';

@Component({
  imports: [ToastCard],
  template: `<ui-toast-card [toast]="toast()" [canAct]="canAct" inline />`,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
class Host {
  readonly toast = signal<Toast>({ id: 0, message: '', tone: 'info' });
  allowed = false;
  readonly canAct = (): boolean => this.allowed;
}

describe('ToastCard', () => {
  it('com [canAct] negando, Desfazer e ✕ não fazem nada; liberado, funcionam', async () => {
    const service = TestBed.inject(ToastService);
    const run = vi.fn();
    const id = service.show('Penalidade aplicada', { action: { label: 'Desfazer', run } });
    const fixture = TestBed.createComponent(Host);
    fixture.componentInstance.toast.set(service.toasts()[0]);
    await fixture.whenStable();
    const el = fixture.nativeElement as HTMLElement;
    const undo = Array.from(el.querySelectorAll('button')).find((b) => b.textContent?.trim() === 'Desfazer')!;
    const close = el.querySelector<HTMLButtonElement>('[aria-label="Fechar aviso"]')!;
    expect(el.querySelector('ui-toast-card')!.className).not.toContain('shadow-float'); // inline: sem flutuar

    undo.click();
    close.click();
    expect(run).not.toHaveBeenCalled();
    expect(service.toasts().map((t) => t.id)).toEqual([id]);

    fixture.componentInstance.allowed = true;
    undo.click();
    expect(run).toHaveBeenCalledOnce();
    expect(service.toasts()).toHaveLength(0);
  });
});
