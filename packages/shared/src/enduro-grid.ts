/**
 * Grid de largada do Enduro (por categoria e dia): corpo de geração e resposta da API.
 * Tipos importados pelo front com `import type`; o schema só é usado pela API.
 */
import { z } from 'zod';
import type { InspectionStatus } from './registrations-defaults.js';

export const ENDURO_GRID_METHODS = ['GRID_DRAW', 'GRID_REGISTRATION_ORDER', 'RACE_NUMBER'] as const;
export type EnduroGridMethod = (typeof ENDURO_GRID_METHODS)[number];
export const ENDURO_GRID_METHOD_LABELS: Record<EnduroGridMethod, string> = {
  GRID_DRAW: 'Sorteio',
  GRID_REGISTRATION_ORDER: 'Ordem de inscrição',
  RACE_NUMBER: 'Nº de largada',
};

export const ENDURO_GRID_DEFAULTS = { method: 'GRID_DRAW', firstStart: '08:00', intervalSeconds: 60, ridersPerSlot: 1 } as const satisfies {
  method: EnduroGridMethod;
  firstStart: string;
  intervalSeconds: number;
  ridersPerSlot: number;
};

export const generateEnduroGridSchema = z.object({
  method: z.enum(ENDURO_GRID_METHODS, 'Escolha a ordem de largada.'),
  /** `HH:mm` no fuso do evento. */
  firstStart: z.string('Informe o horário da primeira largada.').regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Horário inválido. Use HH:mm (ex.: 08:00).'),
  intervalSeconds: z
    .number('Informe o intervalo em segundos.')
    .int('O intervalo deve ser um número inteiro de segundos.')
    .min(30, 'O intervalo mínimo é 30 segundos.')
    .max(3600, 'O intervalo máximo é 3600 segundos.')
    .refine((n) => n % 30 === 0, 'O intervalo deve ser múltiplo de 30 segundos.'),
  ridersPerSlot: z
    .number('Informe quantos pilotos largam por horário.')
    .int('Pilotos por horário deve ser um número inteiro.')
    .min(1, 'Pelo menos 1 piloto por horário.')
    .max(10, 'No máximo 10 pilotos por horário.'),
});
export type GenerateEnduroGridRequest = z.input<typeof generateEnduroGridSchema>;

/** Corpo de POST …/grid/append: inclui um piloto confirmado no fim do grid já gerado. */
export const appendEnduroGridSchema = z.object({
  registrationId: z.uuid('Inscrição inválida.'),
});
export type AppendEnduroGridRequest = z.input<typeof appendEnduroGridSchema>;

export interface EnduroStartMissingDto {
  registrationId: string;
  raceNumber: string;
  pilotName: string;
  team: string | null;
  inspectionStatus: InspectionStatus;
}

export interface EnduroStartPositionDto extends EnduroStartMissingDto {
  position: number;
  /** Instante da largada (ISO, UTC); exiba no `timeZone` do evento. */
  startAt: string;
  /** false = a inscrição deixou de estar confirmada depois do grid. */
  active: boolean;
}

/** Resposta de GET/POST /api/events/:id/enduro/:eventCategoryId/:day/grid. */
export interface EnduroStartGridDto {
  eventName: string;
  categoryName: string;
  day: string;
  days: string[];
  timeZone: string;
  /** Grid atual (null = ainda não gerado). `firstStart` é `HH:mm` no fuso do evento. */
  generated: {
    method: EnduroGridMethod;
    seed: number | null;
    firstStart: string;
    intervalSeconds: number;
    ridersPerSlot: number;
    generatedAt: string;
    generatedBy: { id: string; name: string } | null;
  } | null;
  positions: EnduroStartPositionDto[];
  /** Confirmados que não estão no grid (confirmaram depois de gerado). */
  missing: EnduroStartMissingDto[];
  /** Grid existe, mas não bate com os confirmados de agora. */
  stale: boolean;
  confirmedCount: number;
  canGenerate: boolean;
  /** Por que não dá para gerar (null quando `canGenerate`). */
  lockedReason: string | null;
  /**
   * Pode incluir piloto no fim do grid: grid gerado, dia não oficializado e evento aberto. Passagem de CH
   * lançada não impede (é justamente o caso do piloto atrasado).
   */
  canAppend: boolean;
  /** Horário (ISO, UTC) que o próximo piloto incluído no fim do grid recebe (null sem grid gerado). */
  nextStartAt: string | null;
}
