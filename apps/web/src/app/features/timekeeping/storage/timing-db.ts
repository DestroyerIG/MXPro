import Dexie, { type EntityTable } from 'dexie';
import type { HeatPackDto, TimingEventDto, TimingRejectCode } from '@mxpro/shared';

export const TIMING_DB_NAME = 'mxpro-timing';

/**
 * Evento como guardado no aparelho: o contrato da API + o estado de sincronização.
 * `origin` diferencia o que este aparelho lançou (LOCAL) do que veio de outro cronometrista (REMOTE).
 */
export type LocalTimingEvent = TimingEventDto & {
  syncState: 'PENDING' | 'SYNCED' | 'REJECTED';
  origin: 'LOCAL' | 'REMOTE';
  rejectCode?: TimingRejectCode;
};

/** Pacote offline da bateria; `heatId` (cópia de `heat.id`) é a chave primária da tabela. */
export type StoredHeatPack = HeatPackDto & { heatId: string; downloadedAt: number };
export interface MetaRow {
  key: string;
  value: unknown;
}

/**
 * Banco local (IndexedDB) via Dexie. Escolhemos o Dexie em vez do IndexedDB "cru" porque a API
 * nativa é toda em callbacks; o Dexie dá Promises, índices compostos e versões de esquema.
 * A string do `stores` lista só a chave primária e os índices, não todas as colunas.
 */
export class TimingDb extends Dexie {
  events!: EntityTable<LocalTimingEvent, 'id'>;
  packs!: EntityTable<StoredHeatPack, 'heatId'>;
  meta!: EntityTable<MetaRow, 'key'>;

  constructor() {
    super(TIMING_DB_NAME);
    this.version(1).stores({
      events: 'id, heatId, [heatId+syncState]',
      packs: 'heatId',
      meta: 'key',
    });
  }
}
