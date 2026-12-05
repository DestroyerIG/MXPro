import { TestBed } from '@angular/core/testing';
import { ToastService } from '../../../../shared/ui/toast/toast.service';
import { DRAFT_STAGE_3, eventDto } from '../../events/events.testing';
import { RegistrationLinkCard } from './registration-link-card';

describe('RegistrationLinkCard', () => {
  async function render(event = eventDto()) {
    const fixture = TestBed.createComponent(RegistrationLinkCard);
    fixture.componentRef.setInput('event', event);
    await fixture.whenStable();
    const el = fixture.nativeElement as HTMLElement;
    const button = (label: string) =>
      Array.from(el.querySelectorAll('button')).find((b) => b.textContent?.trim() === label)!;
    return { fixture, el, button, toast: TestBed.inject(ToastService) };
  }

  const originalClipboard = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
  afterEach(() => {
    // Devolve a área de transferência original para não vazar o stub para outros testes.
    if (originalClipboard) Object.defineProperty(navigator, 'clipboard', originalClipboard);
    else delete (navigator as unknown as Record<string, unknown>)['clipboard'];
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  function stubClipboard(writeText: (t: string) => Promise<void>) {
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
  }

  it('evento publicado mostra o link, o selo, o QR e os botões', async () => {
    const { el } = await render();
    const input = el.querySelector<HTMLInputElement>('input[readonly]')!;
    expect(input.value).toBe(`${location.origin}/inscricao/${eventDto().id}`);
    expect(el.textContent).toContain('Inscrições abertas');
    expect(el.querySelector('svg path')).not.toBeNull();
    const open = el.querySelector('a')!;
    expect(open.textContent?.trim()).toBe('Abrir');
    expect(open.getAttribute('target')).toBe('_blank');
    expect(open.getAttribute('rel')).toBe('noopener');
  });

  it('rascunho convida a publicar, sem link', async () => {
    const { el } = await render(DRAFT_STAGE_3);
    expect(el.textContent).toContain('Publique o evento para abrir as inscrições.');
    expect(el.querySelector('input')).toBeNull();
  });

  it.each(['FINISHED', 'CANCELED'] as const)('evento %s não mostra o cartão', async (status) => {
    const { el } = await render(eventDto({ status }));
    expect(el.textContent?.trim()).toBe('');
  });

  it('Copiar grava o link na área de transferência e avisa', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    stubClipboard(writeText);
    const { button, toast, fixture } = await render();
    button('Copiar').click();
    await fixture.whenStable();
    expect(writeText).toHaveBeenCalledWith(`${location.origin}/inscricao/${eventDto().id}`);
    expect(toast.toasts().map((t) => t.message)).toContain('Link copiado');
  });

  it('se a área de transferência falhar, avisa para copiar à mão', async () => {
    stubClipboard(() => Promise.reject(new Error('negado')));
    const { button, toast, fixture } = await render();
    button('Copiar').click();
    await fixture.whenStable();
    expect(toast.toasts().map((t) => t.message)).toContain('Não foi possível copiar. Selecione o link e copie.');
  });

  it('trocar o evento atualiza o link', async () => {
    const { fixture, el } = await render();
    fixture.componentRef.setInput('event', eventDto({ id: 'outro-id' }));
    await fixture.whenStable();
    expect(el.querySelector<HTMLInputElement>('input')!.value).toBe(`${location.origin}/inscricao/outro-id`);
  });

  it('Baixar QR Code baixa inscricao-<slug>.png e revoga a URL depois', async () => {
    const blob = new Blob(['x'], { type: 'image/png' });
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({ fillRect: () => undefined } as unknown as CanvasRenderingContext2D);
    vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation((cb) => cb(blob));
    URL.createObjectURL = vi.fn().mockReturnValue('blob:fake');
    URL.revokeObjectURL = vi.fn();
    let downloaded = '';
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      downloaded = this.download;
    });
    const { button, fixture } = await render(eventDto({ name: 'Copa Verão / Etapa 2' }));
    vi.useFakeTimers();
    button('Baixar QR Code').click();
    await vi.advanceTimersByTimeAsync(0);
    expect(downloaded).toBe('inscricao-copa-verao-etapa-2.png');
    expect(URL.revokeObjectURL).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1000);
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:fake');
    expect(document.body.querySelector('a[download]')).toBeNull();
    await fixture.whenStable();
  });
});
