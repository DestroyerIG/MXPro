import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';
import { qrSvgPath } from '../../../shared/qr/qr-code';

/**
 * QR Code do Pix, desenhado no navegador a partir do "copia e cola" (o mesmo texto que o banco lê).
 *
 * Em vez de injetar um SVG pronto como HTML (o Angular o "sanitizaria" por segurança), montamos o
 * desenho com binding de atributos: um único <path> com um quadradinho por módulo escuro. Fica
 * nítido em qualquer tamanho e não depende da imagem do Mercado Pago (que vem vazia na sandbox).
 */
@Component({
  selector: 'app-pix-qr',
  template: `
    <svg
      role="img"
      [attr.aria-label]="label()"
      [attr.viewBox]="viewBox()"
      shape-rendering="crispEdges"
      class="block h-auto w-full rounded-md bg-white"
    >
      <path [attr.d]="path()" fill="#000" />
    </svg>
  `,
  host: { class: 'block' },
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class PixQr {
  /** Pix "copia e cola" (BR Code). */
  readonly payload = input.required<string>();
  readonly label = input('QR Code do Pix');

  // computed(): recalcula só quando o payload muda. A matemática do QR vive em shared/qr.
  private readonly drawing = computed(() => qrSvgPath(this.payload()));
  protected readonly viewBox = computed(() => this.drawing().viewBox);
  protected readonly path = computed(() => this.drawing().d);
}
