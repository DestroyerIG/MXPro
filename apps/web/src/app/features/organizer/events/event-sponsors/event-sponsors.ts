import { httpResource } from '@angular/common/http';
import { ChangeDetectionStrategy, Component, inject, input, linkedSignal, signal } from '@angular/core';
import { type BoardSettingsDto, type EventSponsorDto, MAX_EVENT_SPONSORS } from '@mxpro/shared';
import { toApiProblem } from '../../../../core/http/api-problem';
import { Button } from '../../../../shared/ui/button/button';
import { ToastService } from '../../../../shared/ui/toast/toast.service';
import { EventsApi, eventBoardUrl, eventSponsorsUrl } from '../events-api';

interface SponsorRow {
  /** Identidade estável da linha para o `track` (a posição muda ao reordenar). */
  key: number;
  name: string;
  logoUrl: string;
}

/**
 * Aba "Patrocinadores": a lista que passa no rodapé do telão. O organizador edita a lista inteira
 * na tela e salva de uma vez (a API substitui tudo; a ordem do array é a ordem de exibição).
 * Aqui não usamos Signal Forms: são N linhas dinâmicas com subir/descer, que ficam mais simples
 * como um signal de lista (cada edição gera uma lista nova, sem mutar a anterior).
 */
@Component({
  selector: 'app-event-sponsors',
  imports: [Button],
  templateUrl: './event-sponsors.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class EventSponsors {
  private readonly api = inject(EventsApi);
  private readonly toasts = inject(ToastService);

  readonly eventId = input.required<string>();
  readonly editable = input(false);

  protected readonly max = MAX_EVENT_SPONSORS;
  protected readonly sponsors = httpResource<{ sponsors: EventSponsorDto[] }>(() => eventSponsorsUrl(this.eventId()));

  private nextKey = 0;
  /** linkedSignal: recomeça da resposta da API sempre que ela chega (carga ou recarga), e aceita edição local. */
  protected readonly rows = linkedSignal<SponsorRow[]>(() =>
    (this.sponsors.value()?.sponsors ?? []).map((s) => ({ key: this.nextKey++, name: s.name, logoUrl: s.logoUrl })),
  );

  protected readonly error = signal<string | null>(null);
  protected readonly busy = signal(false);

  // --- opção do telão: grava na hora, ao marcar/desmarcar ---
  protected readonly board = httpResource<BoardSettingsDto>(() => eventBoardUrl(this.eventId()));
  protected readonly boardBusy = signal(false);

  protected async setAlternatesEnduro(box: HTMLInputElement): Promise<void> {
    const checked = box.checked;
    this.error.set(null);
    this.boardBusy.set(true);
    try {
      this.board.set(await this.api.saveBoardSettings(this.eventId(), { alternatesEnduro: checked }));
      this.toasts.show(checked ? 'O telão vai alternar com o Enduro.' : 'O telão não alterna mais com o Enduro.', { tone: 'ok' });
    } catch (err) {
      this.error.set(toApiProblem(err).message);
      // O valor gravado não mudou, então o binding `[checked]` não redesenha: a caixa volta na mão.
      box.checked = !checked;
    } finally {
      this.boardBusy.set(false);
    }
  }

  protected add(): void {
    if (this.rows().length >= MAX_EVENT_SPONSORS) return;
    this.rows.update((rows) => [...rows, { key: this.nextKey++, name: '', logoUrl: 'https://' }]);
  }

  protected set(key: number, field: 'name' | 'logoUrl', value: string): void {
    this.rows.update((rows) => rows.map((r) => (r.key === key ? { ...r, [field]: value } : r)));
  }

  protected remove(key: number): void {
    this.rows.update((rows) => rows.filter((r) => r.key !== key));
  }

  protected move(index: number, delta: -1 | 1): void {
    this.rows.update((rows) => {
      const to = index + delta;
      if (to < 0 || to >= rows.length) return rows;
      const next = [...rows];
      [next[index], next[to]] = [next[to], next[index]];
      return next;
    });
  }

  /** Mesma regra da API (https e nome preenchido), para avisar antes de enviar. */
  private validate(): string | null {
    const rows = this.rows();
    if (rows.length > MAX_EVENT_SPONSORS) return `Use no máximo ${MAX_EVENT_SPONSORS} patrocinadores.`;
    for (const [i, r] of rows.entries()) {
      if (!r.name.trim()) return `Patrocinador ${i + 1}: informe o nome.`;
      if (!/^https:\/\/[^\s/]+/i.test(r.logoUrl.trim())) return `Patrocinador ${i + 1}: use um endereço de logo que comece com https://.`;
    }
    return null;
  }

  protected async save(): Promise<void> {
    const problem = this.validate();
    this.error.set(problem);
    if (problem) return;
    this.busy.set(true);
    try {
      await this.api.saveSponsors(
        this.eventId(),
        this.rows().map((r) => ({ name: r.name.trim(), logoUrl: r.logoUrl.trim() })),
      );
      this.toasts.show('Patrocinadores salvos.', { tone: 'ok' });
      this.sponsors.reload();
    } catch (err) {
      this.error.set(toApiProblem(err).message);
    } finally {
      this.busy.set(false);
    }
  }
}
