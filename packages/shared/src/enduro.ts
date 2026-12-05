/**
 * Contratos do Enduro com tempo digitado (spec §6): a grade que a secretaria preenche e o corpo de
 * gravação. Tipos importados pelo front com `import type`; o schema só é usado pela API.
 */
import { z } from 'zod';
import type { CategoryDayState } from './official.js';

export interface EnduroGridRowDto {
  registrationId: string;
  raceNumber: string;
  fullName: string;
  team: string | null;
  bike: string;
  /** Tempo vigente por chave de especial, em ms (célula vazia não aparece). */
  times: Record<string, number>;
  result: {
    position: number | null;
    totalMs: number | null;
    gapMs: number | null;
    status: 'FINISHED' | 'INCOMPLETE' | 'OUT_OF_TIME';
    points: number;
  };
}

export interface EnduroGridDto {
  eventCategoryId: string;
  categoryName: string;
  day: string;
  days: string[];
  specials: { key: string; name: string }[];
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
        /** Nulo apaga o tempo (vira um novo registro, nunca um DELETE). */
        timeMs: z
          .number()
          .int('Tempo inválido.')
          .min(1000, 'O tempo mínimo é 1 segundo.')
          .max(86_400_000, 'O tempo máximo é 24 horas.')
          .nullable(),
        reason: z.string().trim().min(5, 'Informe o motivo (mínimo de 5 caracteres).').max(500, 'O motivo deve ter até 500 caracteres.').optional(),
      }),
    )
    .min(1, 'Envie ao menos um tempo.')
    .max(500, 'Envie no máximo 500 tempos por vez.'),
});
export type SaveEnduroTimesRequest = z.input<typeof saveEnduroTimesSchema>;
