import { httpResource } from '@angular/common/http';
import { ChangeDetectionStrategy, Component, DestroyRef, computed, inject, output, signal, viewChild } from '@angular/core';
import { MAX_MUSIC_TRACKS, type MusicLibraryDto, type MusicTrackDto, createMusicTrackSchema } from '@mxpro/shared';
import { toApiProblem } from '../../../../core/http/api-problem';
import { Button } from '../../../../shared/ui/button/button';
import { ConfirmDialog } from '../../../../shared/ui/confirm-dialog/confirm-dialog';
import { ToastService } from '../../../../shared/ui/toast/toast.service';
import { MUSIC_URL, MusicApi } from '../music-api';
import { UPLOAD_FILE } from '../upload-file';

interface UploadState {
  name: string;
  index: number;
  total: number;
  percent: number;
}

/**
 * "Músicas do telão" (ADR 0015): lista geral, usada por todas as TVs com a música ligada. Cada ação grava na hora.
 * O arquivo vai do navegador direto para o armazenamento; a API só reserva a vaga e confere o que chegou.
 */
@Component({
  selector: 'app-music-library',
  imports: [Button, ConfirmDialog],
  templateUrl: './music-library.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class MusicLibrary {
  private readonly api = inject(MusicApi);
  private readonly toasts = inject(ToastService);
  private readonly uploadFile = inject(UPLOAD_FILE);

  /** Entrou ou saiu música: a tela de Telões atualiza a contagem. */
  readonly changed = output<void>();

  protected readonly max = MAX_MUSIC_TRACKS;
  protected readonly library = httpResource<MusicLibraryDto>(() => ({ url: MUSIC_URL, cache: 'no-cache' }));
  protected readonly tracks = computed(() => (this.library.hasValue() ? this.library.value().tracks : []));

  protected readonly uploading = signal<UploadState | null>(null);
  /** Um aviso por arquivo que não entrou (some no próximo envio). */
  protected readonly uploadErrors = signal<string[]>([]);
  /** Gravando ordem, título ou remoção: uma ação por vez. */
  protected readonly busy = signal(false);
  protected readonly pendingRemove = signal<MusicTrackDto | null>(null);

  private readonly confirmDialog = viewChild.required(ConfirmDialog);
  /** Saiu da tela com envio em andamento: termina o arquivo atual e para. */
  private destroyed = false;

  constructor() {
    inject(DestroyRef).onDestroy(() => (this.destroyed = true));
  }

  protected megabytes(track: MusicTrackDto): string {
    return `${(track.sizeBytes / 1024 / 1024).toLocaleString('pt-BR', { maximumFractionDigits: 1 })} MB`;
  }

  private setTracks(tracks: MusicTrackDto[]): void {
    this.library.set({ configured: true, tracks });
  }
  private notifyChanged(): void {
    if (!this.destroyed) this.changed.emit();
  }

  protected async onFiles(input: HTMLInputElement): Promise<void> {
    const files = Array.from(input.files ?? []);
    // Limpa o campo: escolher o MESMO arquivo de novo precisa disparar `change` outra vez.
    input.value = '';
    if (files.length === 0 || this.uploading()) return;
    this.uploadErrors.set([]);
    for (const [i, file] of files.entries()) {
      if (this.destroyed) break;
      this.uploading.set({ name: file.name, index: i + 1, total: files.length, percent: 0 });
      const problem = await this.sendOne(file);
      if (problem) this.uploadErrors.update((list) => [...list, `${file.name}: ${problem}`]);
    }
    this.uploading.set(null);
  }

  /** Envia um arquivo; devolve o motivo se não deu certo. */
  private async sendOne(file: File): Promise<string | null> {
    const body = createMusicTrackSchema.safeParse({ fileName: file.name, sizeBytes: file.size });
    if (!body.success) return body.error.issues[0]?.message ?? 'Arquivo inválido.';

    let id: string | null = null;
    try {
      const created = await this.api.create(body.data);
      id = created.id;
      try {
        await this.uploadFile(created.uploadUrl, file, (percent) => this.uploading.update((u) => (u ? { ...u, percent } : u)));
      } catch {
        await this.discard(id);
        return 'o envio falhou. Verifique a internet e tente de novo.';
      }
      const track = await this.api.confirm(id);
      this.setTracks([...this.tracks().filter((t) => t.id !== track.id), track]);
      this.notifyChanged();
      return null;
    } catch (err) {
      if (id) await this.discard(id);
      return toApiProblem(err).message;
    }
  }

  /** Libera a vaga de um envio que falhou. Se nem isto der certo, a API limpa sozinha depois de 2 h. */
  private async discard(id: string): Promise<void> {
    await this.api.remove(id).catch(() => undefined);
  }

  protected async move(index: number, delta: -1 | 1): Promise<void> {
    const ids = this.tracks().map((t) => t.id);
    const [id] = ids.splice(index, 1);
    if (!id) return;
    ids.splice(index + delta, 0, id);
    await this.run(async () => this.library.set(await this.api.reorder(ids)));
  }

  protected async rename(track: MusicTrackDto, input: HTMLInputElement): Promise<void> {
    const title = input.value.trim();
    // Enquanto a API não confirma, o signal não muda e o binding não redesenha: o campo volta na mão.
    input.value = track.title;
    if (!title || title === track.title) return;
    await this.run(async () => {
      const updated = await this.api.rename(track.id, title);
      this.setTracks(this.tracks().map((t) => (t.id === updated.id ? updated : t)));
    });
  }

  protected askRemove(track: MusicTrackDto): void {
    this.pendingRemove.set(track);
    this.confirmDialog().open();
  }

  protected async confirmRemove(): Promise<void> {
    const track = this.pendingRemove();
    if (!track) return;
    await this.run(async () => {
      await this.api.remove(track.id);
      this.setTracks(this.tracks().filter((t) => t.id !== track.id));
      this.notifyChanged();
    });
  }

  /** Uma ação por vez; se falhar, mostra o motivo e relê a lista (outra pessoa pode ter mexido). */
  private async run(action: () => Promise<void>): Promise<void> {
    this.busy.set(true);
    try {
      await action();
    } catch (err) {
      this.toasts.show(toApiProblem(err).message, { tone: 'danger' });
      if (!this.destroyed) this.library.reload();
    } finally {
      this.busy.set(false);
    }
  }
}
