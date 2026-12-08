import { ChangeDetectionStrategy, Component, type ElementRef, inject, signal, viewChild } from '@angular/core';
import { ACCESS_LINK_TTL_HOURS } from '@mxpro/shared';
import { Button } from '../../../../shared/ui/button/button';
import { ToastService } from '../../../../shared/ui/toast/toast.service';

/**
 * Mostra o link de acesso recém-gerado. O token só existe nesta resposta da API (no banco fica só o hash),
 * então o diálogo o guarda em memória enquanto está aberto e o esquece ao fechar: não dá para ver de novo.
 * Mesmo padrão dos outros diálogos: <dialog> nativo; o pai chama `open()` via `viewChild`.
 */
@Component({
  selector: 'app-access-link-dialog',
  imports: [Button],
  template: `
    <dialog
      #dialog
      aria-labelledby="access-link-title"
      class="m-auto w-[min(34rem,calc(100vw-2rem))] rounded-lg border border-line bg-surface p-0 text-ink backdrop:bg-black/50"
      (close)="onClosed()"
    >
      <div class="grid gap-4 p-5">
        <h2 id="access-link-title" class="text-lg font-bold">Link de acesso de {{ name() }}</h2>
        <p class="text-sm text-ink-2">
          Vale por {{ ttlHours }} horas e só pode ser usado uma vez. Envie só para essa pessoa.
        </p>
        <label class="text-xs font-bold text-ink-2" for="access-link-url">Endereço do link</label>
        <input
          #field
          id="access-link-url"
          type="text"
          readonly
          class="h-10 w-full rounded-md border border-control bg-surface px-3 text-sm text-ink"
          [value]="url()"
          (focus)="field.select()"
        />
        <p class="text-xs text-ink-2">Este link não aparece de novo depois que você fechar esta janela.</p>
        <div class="flex flex-wrap justify-end gap-2">
          <button uiButton type="button" variant="secondary" (click)="close()">Fechar</button>
          <button uiButton type="button" (click)="copy(field)">Copiar</button>
        </div>
      </div>
    </dialog>
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class AccessLinkDialog {
  private readonly toasts = inject(ToastService);
  protected readonly ttlHours = ACCESS_LINK_TTL_HOURS;

  private readonly dialog = viewChild.required<ElementRef<HTMLDialogElement>>('dialog');
  protected readonly name = signal('');
  protected readonly url = signal('');

  open(name: string, accessToken: string): void {
    this.name.set(name);
    this.url.set(`${location.origin}/acesso/${accessToken}`);
    this.dialog().nativeElement.showModal();
  }

  close(): void {
    this.dialog().nativeElement.close();
  }

  protected onClosed(): void {
    // Esquece o link: o aviso "só aparece uma vez" é verdade também na memória da tela.
    this.url.set('');
    this.name.set('');
  }

  /** Copia pelo clipboard; se o navegador recusar (HTTP, permissão), seleciona o texto para copiar à mão. */
  protected async copy(field: HTMLInputElement): Promise<void> {
    try {
      await navigator.clipboard.writeText(this.url());
      this.toasts.show('Link copiado.', { tone: 'ok' });
    } catch {
      field.focus();
      field.select();
      this.toasts.show('Não foi possível copiar sozinho. O link está selecionado: use Ctrl+C.', { tone: 'warn' });
    }
  }
}
