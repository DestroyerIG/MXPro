import { ChangeDetectionStrategy, Component, type ElementRef, InjectionToken, computed, inject, input, linkedSignal, output, signal, viewChild } from '@angular/core';
import { EVENT_LOGO_TYPES } from '@mxpro/shared';
import { toApiProblem } from '../../../../../core/http/api-problem';
import { Button } from '../../../../../shared/ui/button/button';
import { Card } from '../../../../../shared/ui/card/card';
import { ConfirmDialog } from '../../../../../shared/ui/confirm-dialog/confirm-dialog';
import { ToastService } from '../../../../../shared/ui/toast/toast.service';
import { EventsApi, eventLogoSrc } from '../../events-api';
import { type ShrunkImage, shrinkImage } from './shrink-image';

/**
 * InjectionToken: uma "chave" para pedir uma dependência que não é uma classe (aqui, uma função).
 * O padrão é o redutor real; os testes fornecem outro, porque o jsdom não desenha em canvas.
 */
export const SHRINK_IMAGE = new InjectionToken<(file: Blob) => Promise<ShrunkImage>>('SHRINK_IMAGE', {
  providedIn: 'root',
  factory: () => (file) => shrinkImage(file),
});

/**
 * Bloco "Logo do evento" da aba Dados. Salva na hora (não depende do "Salvar alterações" do formulário):
 * escolher o arquivo já reduz a imagem no navegador e envia. A prévia usa a URL com `?v=<logoVersion>`:
 * a API manda cache de um ano, então a versão na URL é o que faz a logo nova aparecer.
 *
 * `input()` / `output()`: entradas e saídas do componente como signals. Aqui o pai passa o evento e
 * é avisado (`changed`) quando a logo muda, para recarregar o evento e atualizar o `logoVersion`.
 */
@Component({
  selector: 'app-event-logo',
  imports: [Button, Card, ConfirmDialog],
  templateUrl: './event-logo.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class EventLogo {
  private readonly api = inject(EventsApi);
  private readonly toasts = inject(ToastService);
  private readonly shrink = inject(SHRINK_IMAGE);

  readonly eventId = input.required<string>();
  readonly eventName = input.required<string>();
  /** Versão atual da logo (null = sem logo). */
  readonly logoVersion = input<string | null>(null);
  /** Só o organizador vê os botões; os outros perfis veem apenas a prévia. */
  readonly editable = input(false);
  /** Disparado depois que a API aceitou enviar ou remover. */
  readonly changed = output<void>();

  protected readonly accept = EVENT_LOGO_TYPES.join(',');
  protected readonly busy = signal(false);
  /**
   * linkedSignal: começa com o valor do input e é gravável. Depois do PUT/DELETE guardamos aqui a versão
   * devolvida, para a prévia mudar já; quando o pai recarregar o evento e o input mudar, ele se realinha.
   */
  protected readonly version = linkedSignal(() => this.logoVersion());
  protected readonly src = computed(() => {
    const version = this.version();
    return version ? eventLogoSrc(this.eventId(), version) : null;
  });
  private readonly fileInput = viewChild.required<ElementRef<HTMLInputElement>>('fileInput');

  protected pickFile(): void {
    this.fileInput().nativeElement.click();
  }

  protected async onFile(event: Event): Promise<void> {
    const input = event.target as HTMLInputElement;
    const file = input.files?.[0];
    // Limpa o campo: escolher o MESMO arquivo de novo precisa disparar `change` outra vez.
    input.value = '';
    if (!file) return;
    this.busy.set(true);
    try {
      const body = await this.shrink(file);
      const { logoVersion } = await this.api.uploadLogo(this.eventId(), body);
      this.version.set(logoVersion);
      this.toasts.show('Logo atualizada', { tone: 'ok' });
      this.changed.emit();
    } catch (err) {
      // O erro do redutor de imagem é um Error comum (mensagem em pt-BR); o da API é HttpErrorResponse (não é Error).
      this.toasts.show(err instanceof Error ? err.message : toApiProblem(err).message, { tone: 'danger' });
    } finally {
      this.busy.set(false);
    }
  }

  protected async remove(): Promise<void> {
    this.busy.set(true);
    try {
      await this.api.removeLogo(this.eventId());
      this.version.set(null);
      this.toasts.show('Logo removida', { tone: 'ok' });
      this.changed.emit();
    } catch (err) {
      this.toasts.show(toApiProblem(err).message, { tone: 'danger' });
    } finally {
      this.busy.set(false);
    }
  }
}
