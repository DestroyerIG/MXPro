import { ChangeDetectionStrategy, Component, type ElementRef, input, signal, viewChild } from '@angular/core';
import type { EventDto } from '@mxpro/shared';
import { Button } from '../../../../shared/ui/button/button';
import { RegistrationLinkCard } from '../../event-dashboard/registration-link-card/registration-link-card';

let nextId = 0;

/**
 * Janela com o link de inscrição do evento: reaproveita o cartão do Painel (endereço, QR, copiar, abrir).
 * Segue o mesmo padrão do diálogo de exclusão: <dialog> nativo com showModal() (foco preso, Esc fecha,
 * fundo inerte) e o foco volta ao botão que abriu.
 *
 * Reaproveitar o componente `RegistrationLinkCard` em vez de copiar o HTML: composição. O pai
 * entrega o evento por `input()` e o cartão cuida do resto.
 */
@Component({
  selector: 'app-registration-link-dialog',
  imports: [Button, RegistrationLinkCard],
  template: `
    <dialog
      #dialog
      [attr.aria-labelledby]="headingId"
      class="m-auto w-[min(40rem,calc(100vw-2rem))] rounded-lg border border-line bg-surface p-0 text-ink backdrop:bg-black/50"
      (close)="restoreFocus()"
    >
      <div class="grid gap-4 p-5">
        <!-- O cartão tem o próprio título "Link de inscrição"; o do diálogo fica só para leitores de tela. -->
        <h2 [id]="headingId" class="sr-only">Link de inscrição</h2>
        @if (opened()) {
          <app-registration-link-card [event]="event()" />
        }
        <div class="flex justify-end">
          <button uiButton type="button" variant="secondary" autofocus (click)="close()">Fechar</button>
        </div>
      </div>
    </dialog>
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class RegistrationLinkDialog {
  readonly event = input.required<EventDto>();

  protected readonly headingId = `registration-link-dialog-${nextId++}`;
  private readonly dialog = viewChild.required<ElementRef<HTMLDialogElement>>('dialog');
  /** O cartão só existe com o diálogo aberto (não gera o QR à toa). */
  protected readonly opened = signal(false);
  private opener: HTMLElement | null = null;

  /**
   * `trigger`: o botão que abriu. Recebido do template (`$event.currentTarget`) porque no Safari clicar
   * num botão não o foca, então `document.activeElement` seria o <body>; ele fica só como reserva.
   */
  open(trigger?: EventTarget | null): void {
    this.opener = trigger instanceof HTMLElement ? trigger : document.activeElement instanceof HTMLElement ? document.activeElement : null;
    this.opened.set(true);
    this.dialog().nativeElement.showModal();
  }

  close(): void {
    this.dialog().nativeElement.close();
    this.restoreFocus();
  }

  /** Chamado também pelo evento `close` (Esc, ou fechar pelo próprio navegador). */
  protected restoreFocus(): void {
    this.opened.set(false);
    this.opener?.focus();
    this.opener = null;
  }
}
