/**
 * Contratos do Enduro com tempo digitado (spec §6): a grade que a secretaria preenche e o corpo de
 * gravação. Tipos importados pelo front com `import type`; o schema só é usado pela API.
 */
import type { EnduroChPenalty, EnduroControl, EnduroControlResult } from '@mxpro/rules-engine';
import { z } from 'zod';
import type { CategoryDayState } from './official.js';

/** Prefixo das chaves de controle de horário (CH); as de especial começam com `es_`. */
export const CONTROL_KEY_PREFIX = 'ch_';
/**
 * Chave da largada digitada pela secretaria (sem grid, ou para corrigir o horário do grid). Gravada como o CH:
 * minuto do dia × 60 000. Quando existe, vale no lugar da largada do grid.
 */
export const START_KEY = 'largada';
/** Último minuto do dia (23:59) em ms: a passagem do CH é gravada como minuto do dia × 60 000. */
export const MAX_CONTROL_TIME_MS = 1439 * 60_000;

export interface EnduroGridRowDto {
  registrationId: string;
  raceNumber: string;
  fullName: string;
  team: string | null;
  bike: string;
  /** Tempo vigente por chave de especial, em ms (célula vazia não aparece). */
  times: Record<string, number>;
  /** Largada que vale para os CH (ISO): a digitada, senão a do grid; null = sem largada. */
  startAt: string | null;
  /** Largada digitada (minuto do dia, fuso do evento); null = não digitada (vale a do grid, se houver). */
  typedStartMinute: number | null;
  /** Passagem vigente por chave de CH, como minuto do dia (0–1439) no fuso do evento (célula vazia não aparece). */
  controls: Record<string, number>;
  result: {
    position: number | null;
    totalMs: number | null;
    gapMs: number | null;
    status: 'FINISHED' | 'INCOMPLETE' | 'OUT_OF_TIME';
    points: number;
    /** Soma das penalidades dos CH, em ms (0 sem CH). */
    chPenaltyMs: number;
    /** Detalhe por CH, na ordem de `EnduroGridDto.controls`; null = sem passagem ou sem largada. */
    controls: (EnduroControlResult | null)[];
  };
}

export interface EnduroGridDto {
  eventCategoryId: string;
  categoryName: string;
  day: string;
  days: string[];
  specials: { key: string; name: string }[];
  /** CH na ordem do percurso; `idealOffsetMinutes` é o tempo ideal desde a largada do piloto. */
  controls: EnduroControl[];
  chPenalty: EnduroChPenalty;
  /** Há grid de largada gerado para esta categoria e dia (opcional: sem ele, a largada é digitada piloto a piloto). */
  startGridGenerated: boolean;
  /** Fuso do evento (IANA): a tela mostra a largada (`startAt`, UTC) nele, o mesmo em que os CH são digitados. */
  timeZone: string;
  state: CategoryDayState;
  /** Regras congeladas (já existe tempo digitado na categoria). */
  frozen: boolean;
  rows: EnduroGridRowDto[];
  officialResultId: string | null;
}

export const saveEnduroTimesSchema = z.object({
  times: z
    .array(
      z.object({
        registrationId: z.uuid('Inscrição inválida.'),
        specialKey: z.string().min(1, 'Especial inválida.').max(20, 'Especial inválida.'),
        /**
         * Nulo apaga o tempo (vira um novo registro, nunca um DELETE). Especial: duração de 1 s a 24 h.
         * CH (`ch_…`) e largada (`largada`): horário = minuto do dia × 60 000 (0 a 23:59).
         */
        timeMs: z.number('Tempo inválido.').nullable(),
        reason: z.string().trim().min(5, 'Informe o motivo (mínimo de 5 caracteres).').max(500, 'O motivo deve ter até 500 caracteres.').optional(),
      })
      .superRefine((item, ctx) => {
        const ms = item.timeMs;
        if (ms === null) return;
        const issue = (message: string) => ctx.addIssue({ code: 'custom', path: ['timeMs'], message });
        if (item.specialKey.startsWith(CONTROL_KEY_PREFIX) || item.specialKey === START_KEY) {
          if (!Number.isInteger(ms) || ms < 0 || ms > MAX_CONTROL_TIME_MS || ms % 60_000 !== 0) issue('Horário inválido.');
          return;
        }
        if (!Number.isInteger(ms)) issue('Tempo inválido.');
        if (ms < 1000) issue('O tempo mínimo é 1 segundo.');
        if (ms > 86_400_000) issue('O tempo máximo é 24 horas.');
      }),
    )
    .min(1, 'Envie ao menos um tempo.')
    .max(500, 'Envie no máximo 500 tempos por vez.'),
});
export type SaveEnduroTimesRequest = z.input<typeof saveEnduroTimesSchema>;
