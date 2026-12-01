import { DOCUMENT, DestroyRef, Injectable, inject, signal } from '@angular/core';
import { SwUpdate } from '@angular/service-worker';

/**
 * Versão nova do app (service worker).
 *
 * O service worker do Angular guarda o app no aparelho para ele abrir sem internet. Quando sai uma versão
 * nova, ele baixa em segundo plano e avisa com `VERSION_READY`; o app aberto continua na versão antiga até
 * recarregar. Aqui só ligamos um aviso: recarregar sozinho no meio de uma bateria tiraria a tela do
 * cronometrista na hora errada. Quem decide é ele, tocando em "Atualizar" (`apply`).
 */
@Injectable({ providedIn: 'root' })
export class AppUpdate {
  // `optional`: em `ng serve` e nos testes o service worker fica desligado (ou nem é provido).
  private readonly sw = inject(SwUpdate, { optional: true });
  private readonly document = inject(DOCUMENT);
  private readonly _updateAvailable = signal(false);

  /** Há versão nova baixada, esperando o usuário atualizar. */
  readonly updateAvailable = this._updateAvailable.asReadonly();

  constructor() {
    if (!this.sw?.isEnabled) return;
    const sub = this.sw.versionUpdates.subscribe((e) => {
      if (e.type === 'VERSION_READY') this._updateAvailable.set(true);
    });
    // Service de root vive o app inteiro; o DestroyRef só importa quando o injetor some (testes).
    inject(DestroyRef).onDestroy(() => sub.unsubscribe());
    // Confere logo se já há versão nova (o SW também confere sozinho ao abrir o app).
    void this.sw.checkForUpdate().catch(() => undefined);
  }

  /** Só por toque do usuário: troca para a versão nova e recarrega a página. */
  async apply(): Promise<void> {
    try {
      await this.sw?.activateUpdate();
    } catch {
      // Falhou ao ativar (ex.: versão já ativa): recarregar já carrega a versão que o SW tiver.
    } finally {
      this.document.location.reload();
    }
  }
}
