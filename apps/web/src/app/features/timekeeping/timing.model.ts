/**
 * Modelo da cronometragem (docs/arquitetura.md §5.2/§5.3).
 *
 * Princípio: o que o cronometrista faz vira EVENTO IMUTÁVEL (append-only). Voltas, último tempo,
 * penalidades e classificação são DERIVADOS da lista de eventos. Corrigir = novo evento (UNDO),
 * nunca editar/apagar. Os tipos vêm de `@mxpro/shared`: tablet e API falam o mesmo contrato.
 */
import type { FinishRule } from '@mxpro/rules-engine';
import type { HeatPackDto, TimingEventDto } from '@mxpro/shared';
import type { LocalTimingEvent } from './storage/timing-db';

export type TimingEventType = TimingEventDto['type'];
/** Evento como a tela o enxerga: contrato da API + estado de envio e origem (este aparelho ou outro). */
export type TimingEvent = LocalTimingEvent;

/**
 * Cartão de piloto na tela. `key` identifica o cartão: é o `registrationId` ou, no piloto
 * "fora da lista" ainda não identificado, `#<nº>` (sem inscrição, só o número digitado).
 */
export interface HeatEntry {
  key: string;
  registrationId: string | null;
  raceNumber: string;
  pilotName: string;
  /** Categoria na qual o piloto corre; nulo no cartão provisório. */
  eventCategoryId: string | null;
  provisional: boolean;
}

/** Chave do cartão a que um evento pertence. */
export function entryKeyOf(e: Pick<TimingEventDto, 'registrationId' | 'payload'>): string {
  return e.registrationId ?? `#${e.payload.raceNumber ?? ''}`;
}

/** Cabeçalho da bateria, derivado do pacote offline. */
export interface HeatInfo {
  id: string;
  label: string;
  eventName: string;
  categoryName: string;
  /** Regra de término da 1ª categoria (relógio da tela); nulo antes de abrir o pacote. */
  finish: FinishRule | null;
}

export const EMPTY_HEAT: HeatInfo = { id: '', label: '', eventName: '', categoryName: '', finish: null };

export function toHeatInfo(pack: HeatPackDto): HeatInfo {
  return {
    id: pack.heat.id,
    label: pack.heat.name,
    eventName: pack.heat.eventName,
    categoryName: pack.heat.categoryNames.join(' / '),
    finish: pack.categories[0]?.config.finish ?? null,
  };
}

export function toHeatEntries(pack: HeatPackDto): HeatEntry[] {
  return pack.entries.map((e) => ({
    key: e.registrationId,
    registrationId: e.registrationId,
    raceNumber: e.raceNumber,
    pilotName: e.pilotName,
    eventCategoryId: e.eventCategoryId,
    provisional: false,
  }));
}
