import { ChangeDetectionStrategy, Component, computed, inject, input, viewChild } from '@angular/core';
import type { ElementRef } from '@angular/core';
import type { EventDto } from '@mxpro/shared';
import { qrPngBlob, qrSvgPath } from '../../../../shared/qr/qr-code';
import { Button } from '../../../../shared/ui/button/button';
import { Card } from '../../../../shared/ui/card/card';
import { StatusBadge } from '../../../../shared/ui/status-badge/status-badge';
import { ToastService } from '../../../../shared/ui/toast/toast.service';
import { registrationBadge } from '../../events/event-status';
import { registrationUrl, slugify } from '../../events/registration-link';

/**
 * Cartão "Link de inscrição" do painel do evento: mostra o endereço público, copia, abre e baixa o QR.
 * Só aparece para evento publicado (link) ou rascunho (convite para publicar).
 */
@Component({
  selector: 'app-registration-link-card',
  imports: [Button, Card, StatusBadge],
  templateUrl: './registration-link-card.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class RegistrationLinkCard {
  private readonly toast = inject(ToastService);

  /** input.required(): o pai é obrigado a passar o evento; trocar o evento recalcula tudo abaixo. */
  readonly event = input.required<EventDto>();

  // viewChild(): referência (em signal) a um elemento do template, aqui o campo do link, para selecioná-lo.
  private readonly field = viewChild<ElementRef<HTMLInputElement>>('linkField');

  protected readonly url = computed(() => registrationUrl(this.event().id));
  protected readonly badge = computed(() => registrationBadge(this.event()));
  protected readonly qr = computed(() => qrSvgPath(this.url()));

  protected async copy(): Promise<void> {
    try {
      // navigator.clipboard pode não existir (http, navegador antigo) ou ser negado: tudo cai no catch.
      await navigator.clipboard.writeText(this.url());
      this.toast.show('Link copiado', { tone: 'ok' });
    } catch {
      this.field()?.nativeElement.select();
      this.toast.show('Não foi possível copiar. Selecione o link e copie.', { tone: 'warn' });
    }
  }

  protected async downloadQr(): Promise<void> {
    try {
      const blob = await qrPngBlob(this.url());
      const href = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = href;
      a.download = `inscricao-${slugify(this.event().name) || 'evento'}.png`;
      // Anexar ao body e revogar só depois: Firefox/Safari podem perder o download se o blob sumir já no clique.
      document.body.appendChild(a);
      try {
        a.click();
      } finally {
        // Sempre remove o link e agenda a revogação, mesmo se o clique lançar.
        a.remove();
        setTimeout(() => URL.revokeObjectURL(href), 1000);
      }
    } catch {
      this.toast.show('Não foi possível gerar o QR Code.', { tone: 'danger' });
    }
  }
}
