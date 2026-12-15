import { httpResource } from '@angular/common/http';
import { ChangeDetectionStrategy, Component, DOCUMENT, DestroyRef, computed, inject, signal, viewChild } from '@angular/core';
import type { ScreenDto, ScreenListDto, ScreenSoundStatus, UpdateScreenSoundRequest } from '@mxpro/shared';
import { SessionService } from '../../../core/auth/session.service';
import { toApiProblem } from '../../../core/http/api-problem';
import { Button } from '../../../shared/ui/button/button';
import { ConfirmDialog } from '../../../shared/ui/confirm-dialog/confirm-dialog';
import { StatusBadge, type StatusTone } from '../../../shared/ui/status-badge/status-badge';
import { Table } from '../../../shared/ui/table/table';
import { ToastService } from '../../../shared/ui/toast/toast.service';
import { MusicLibrary } from './music-library/music-library';
import { ScreenDialog } from './screen-dialog/screen-dialog';
import { SCREENS_URL, ScreensApi } from './screens-api';

/** A lista se atualiza sozinha (o "conectada / sem sinal" de cada TV muda sem ninguém mexer no painel). */
export const SCREENS_REFRESH_MS = 15_000;

const SOUND_BADGES: Record<ScreenSoundStatus, { label: string; tone: StatusTone }> = {
  PLAYING: { label: 'Tocando', tone: 'ok' },
  BLOCKED: { label: 'Aguardando OK na TV', tone: 'warn' },
  ERROR: { label: 'Erro nas músicas', tone: 'danger' },
};

/**
 * Telões (/painel/teloes): TVs conectadas por código de pareamento (ADR 0013). Conecta uma TV pelo código
 * que ela mostra em /telao, troca à distância o evento, a categoria e a música de cada uma, e desconecta.
 */
@Component({
  selector: 'app-screens-page',
  imports: [Button, StatusBadge, Table, ConfirmDialog, ScreenDialog, MusicLibrary],
  templateUrl: './screens-page.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ScreensPage {
  private readonly api = inject(ScreensApi);
  private readonly toasts = inject(ToastService);
  private readonly session = inject(SessionService);

  /**
   * Endereço que se digita na TV. Com `https://`: sem ele, o navegador de algumas TVs trata o texto como pesquisa
   * e abre o Google no lugar do telão.
   */
  protected readonly tvAddress = new URL('telao', inject(DOCUMENT).baseURI).href;

  // `cache: 'no-cache'`: depois de uma ação, a lista tem que ser a de agora, não a do cache do navegador.
  protected readonly list = httpResource<ScreenListDto>(() => ({ url: SCREENS_URL, cache: 'no-cache' }));
  protected readonly screens = computed(() => (this.list.hasValue() ? this.list.value().screens : []));

  /** A biblioteca é do organizador; a secretaria só liga a música e ajusta o volume. */
  protected readonly isOrganizer = computed(() => this.session.user()?.role === 'ORGANIZER');

  /** Ajustes de som ainda não gravados, por TV: valem na tela sobre o que veio da API (a lista recarrega a cada 15 s). */
  private readonly soundDrafts = signal<ReadonlyMap<string, UpdateScreenSoundRequest>>(new Map());
  private readonly savingSound = new Set<string>();
  protected readonly severalPlaying = computed(() => this.screens().filter((s) => this.soundOf(s).musicEnabled).length > 1);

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

  protected soundOf(screen: ScreenDto): UpdateScreenSoundRequest {
    return this.soundDrafts().get(screen.id) ?? { musicEnabled: screen.musicEnabled, musicVolume: screen.musicVolume };
  }

  /** Selo do som: só faz sentido com a música ligada e a TV respondendo. */
  protected soundBadge(screen: ScreenDto): { label: string; tone: StatusTone } | null {
    if (!this.soundOf(screen).musicEnabled) return null;
    if (this.list.hasValue() && this.list.value().musicTrackCount === 0) return { label: 'Nenhuma música enviada', tone: 'warn' };
    if (!screen.online || !screen.eventId) return null;
    // Sem situação: a TV ainda não perguntou de novo, ou está com a página de antes da música (aí, só recarregando).
    return screen.soundStatus ? SOUND_BADGES[screen.soundStatus] : { label: 'Aguardando a TV', tone: 'idle' };
  }

  private setDraft(id: string, draft: UpdateScreenSoundRequest | null): void {
    this.soundDrafts.update((drafts) => {
      const next = new Map(drafts);
      if (draft) next.set(id, draft);
      else next.delete(id);
      return next;
    });
  }

  /**
   * Grava na hora, um pedido por vez em cada TV: quem mexe de novo durante a gravação só troca o rascunho, e o
   * último valor é enviado em seguida (respostas fora de ordem não desfazem o ajuste).
   */
  protected async changeSound(screen: ScreenDto, change: Partial<UpdateScreenSoundRequest>): Promise<void> {
    const { id } = screen;
    this.setDraft(id, { ...this.soundOf(screen), ...change });
    if (this.savingSound.has(id)) return;
    this.savingSound.add(id);
    try {
      for (let sent = this.soundDrafts().get(id); sent; sent = this.soundDrafts().get(id)) {
        const saved = await this.api.updateSound(id, sent);
        if (this.soundDrafts().get(id) !== sent) continue; // mexeram de novo enquanto gravava
        this.list.update((list) => list && { ...list, screens: list.screens.map((s) => (s.id === id ? saved : s)) });
        this.setDraft(id, null);
      }
    } catch (err) {
      this.setDraft(id, null); // o controle volta ao valor gravado
      this.toasts.show(toApiProblem(err).message, { tone: 'danger' });
    } finally {
      this.savingSound.delete(id);
      this.list.reload();
    }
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
