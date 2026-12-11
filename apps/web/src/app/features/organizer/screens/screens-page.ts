import { httpResource } from '@angular/common/http';
import { ChangeDetectionStrategy, Component, DOCUMENT, DestroyRef, computed, inject, signal, viewChild } from '@angular/core';
import type { ScreenDto } from '@mxpro/shared';
import { toApiProblem } from '../../../core/http/api-problem';
import { Button } from '../../../shared/ui/button/button';
import { ConfirmDialog } from '../../../shared/ui/confirm-dialog/confirm-dialog';
import { StatusBadge } from '../../../shared/ui/status-badge/status-badge';
import { Table } from '../../../shared/ui/table/table';
import { ToastService } from '../../../shared/ui/toast/toast.service';
import { ScreenDialog } from './screen-dialog/screen-dialog';
import { SCREENS_URL, ScreensApi } from './screens-api';

/** A lista se atualiza sozinha (o "conectada / sem sinal" de cada TV muda sem ninguém mexer no painel). */
export const SCREENS_REFRESH_MS = 15_000;

/**
 * Telões (/painel/teloes): TVs conectadas por código de pareamento (ADR 0013). Conecta uma TV pelo código
 * que ela mostra em /telao, troca à distância o evento e a categoria de cada uma, e desconecta.
 */
@Component({
  selector: 'app-screens-page',
  imports: [Button, StatusBadge, Table, ConfirmDialog, ScreenDialog],
  templateUrl: './screens-page.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ScreensPage {
  private readonly api = inject(ScreensApi);
  private readonly toasts = inject(ToastService);

  /**
   * Endereço que se digita na TV. Com `https://`: sem ele, o navegador de algumas TVs trata o texto como pesquisa
   * e abre o Google no lugar do telão.
   */
  protected readonly tvAddress = new URL('telao', inject(DOCUMENT).baseURI).href;

  // `cache: 'no-cache'`: depois de uma ação, a lista tem que ser a de agora, não a do cache do navegador.
  protected readonly list = httpResource<{ screens: ScreenDto[] }>(() => ({ url: SCREENS_URL, cache: 'no-cache' }));
  protected readonly screens = computed(() => (this.list.hasValue() ? this.list.value().screens : []));

  protected readonly busyIds = signal<ReadonlySet<string>>(new Set());
  protected readonly pendingRemove = signal<ScreenDto | null>(null);

  private readonly dialog = viewChild.required(ScreenDialog);
  private readonly confirmDialog = viewChild.required(ConfirmDialog);

  constructor() {
    const timer = setInterval(() => this.list.reload(), SCREENS_REFRESH_MS);
    inject(DestroyRef).onDestroy(() => clearInterval(timer));
  }

  protected showing(screen: ScreenDto): string {
    if (!screen.eventName) return 'Sem evento';
    return `${screen.eventName} • ${screen.categoryName ? `Só ${screen.categoryName}` : 'Todas as categorias'}`;
  }

  protected openPair(): void {
    this.dialog().openPair();
  }
  protected openEdit(screen: ScreenDto): void {
    this.dialog().openEdit(screen);
  }

  protected onSaved({ screen, paired }: { screen: ScreenDto; paired: boolean }): void {
    this.list.reload();
    this.toasts.show(paired ? `${screen.name} conectada. Ela muda para o telão em instantes.` : `${screen.name} atualizada. A TV muda em até 10 segundos.`, {
      tone: 'ok',
    });
  }

  protected askRemove(screen: ScreenDto): void {
    this.pendingRemove.set(screen);
    this.confirmDialog().open();
  }

  protected async confirmRemove(): Promise<void> {
    const screen = this.pendingRemove();
    if (!screen) return;
    this.busyIds.update((ids) => new Set(ids).add(screen.id));
    try {
      await this.api.remove(screen.id);
      this.toasts.show(`${screen.name} desconectada.`, { tone: 'ok' });
    } catch (err) {
      this.toasts.show(toApiProblem(err).message, { tone: 'danger' });
    } finally {
      this.busyIds.update((ids) => {
        const next = new Set(ids);
        next.delete(screen.id);
        return next;
      });
      this.list.reload();
    }
  }
}
