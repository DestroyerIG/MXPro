import { Injectable } from '@angular/core';
import type { HeatPackDto, TimingRejectCode } from '@mxpro/shared';
import { TimingDb, type LocalTimingEvent, type StoredHeatPack } from './timing-db';

/**
 * Acesso ao armazenamento local da cronometragem.
 *
 * `providedIn: 'root'` cria um singleton sem precisar listar em `providers`. Como só a feature
 * `timekeeping` (lazy) importa este arquivo, o Dexie vai para o bundle dela e não para o principal.
 * Nada aqui apaga evento de tempo: `markSynced`/`markRejected` só mudam o estado de envio
 * (`deletePack` apaga só o pacote baixado, nunca eventos).
 */
@Injectable({ providedIn: 'root' })
export class TimingStore {
  private readonly db = new TimingDb();

  /** Id estável deste aparelho (gerado uma vez e guardado no banco). */
  async deviceId(): Promise<string> {
    const existing = await this.getMeta<string>('deviceId');
    if (existing) return existing;
    // Transação evita que duas chamadas simultâneas gerem ids diferentes.
    return this.db.transaction('rw', this.db.meta, async () => {
      const again = await this.db.meta.get('deviceId');
      if (again) return again.value as string;
      const id = crypto.randomUUID();
      await this.db.meta.put({ key: 'deviceId', value: id });
      return id;
    });
  }

  async add(e: LocalTimingEvent): Promise<void> {
    await this.db.events.add(e);
  }

  eventsOf(heatId: string): Promise<LocalTimingEvent[]> {
    return this.db.events.where('heatId').equals(heatId).toArray();
  }

  /** Pendentes da bateria, do mais antigo para o mais novo (a ordem de envio). */
  async pending(heatId: string, limit: number): Promise<LocalTimingEvent[]> {
    const rows = await this.db.events.where('[heatId+syncState]').equals([heatId, 'PENDING']).toArray();
    return rows.sort((a, b) => a.deviceTimestamp - b.deviceTimestamp).slice(0, limit);
  }

  /** Todos os pendentes do aparelho, de qualquer bateria (o envio separa por bateria). */
  allPending(): Promise<LocalTimingEvent[]> {
    return this.db.events.filter((e) => e.syncState === 'PENDING').toArray();
  }

  pendingCount(): Promise<number> {
    // Varredura simples: a fila é pequena e o índice composto só serve quando se conhece a bateria.
    return this.db.events.filter((e) => e.syncState === 'PENDING').count();
  }

  async markSynced(ids: string[]): Promise<void> {
    await this.db.events.where('id').anyOf(ids).modify({ syncState: 'SYNCED' });
  }

  async markRejected(list: { id: string; code: TimingRejectCode }[]): Promise<void> {
    await this.db.transaction('rw', this.db.events, async () => {
      for (const { id, code } of list) {
        await this.db.events.update(id, { syncState: 'REJECTED', rejectCode: code });
      }
    });
  }

  /**
   * Grava eventos vindos do servidor (outros cronometristas ou eco dos nossos).
   * Id já existente não é sobrescrito: o local manda. Única exceção: se o nosso era "fora da lista"
   * (sem `registrationId`) e o servidor identificou o piloto, completamos o vínculo.
   */
  async putRemote(events: LocalTimingEvent[]): Promise<void> {
    await this.db.transaction('rw', this.db.events, async () => {
      for (const incoming of events) {
        const current = await this.db.events.get(incoming.id);
        if (!current) {
          await this.db.events.add({ ...incoming, origin: 'REMOTE', syncState: 'SYNCED' });
        } else {
          const patch: Partial<LocalTimingEvent> = { syncState: 'SYNCED', rejectCode: undefined };
          if (current.registrationId === null && incoming.registrationId !== null) {
            patch.registrationId = incoming.registrationId;
          }
          await this.db.events.update(incoming.id, patch);
        }
      }
    });
  }

  async savePack(pack: HeatPackDto): Promise<void> {
    await this.db.packs.put({ ...pack, heatId: pack.heat.id, downloadedAt: Date.now() });
  }

  getPack(heatId: string): Promise<StoredHeatPack | undefined> {
    return this.db.packs.get(heatId);
  }

  /** Remove só o PACOTE (pilotos e regras) de uma bateria; os eventos de tempo ficam. */
  async deletePack(heatId: string): Promise<void> {
    await this.db.packs.delete(heatId);
  }

  listPacks(): Promise<StoredHeatPack[]> {
    return this.db.packs.toArray();
  }

  async getMeta<T>(key: string): Promise<T | undefined> {
    return (await this.db.meta.get(key))?.value as T | undefined;
  }

  async setMeta(key: string, value: unknown): Promise<void> {
    await this.db.meta.put({ key, value });
  }

  /** Fecha a conexão (usado nos testes para poder apagar o banco). */
  close(): void {
    this.db.close();
  }
}
