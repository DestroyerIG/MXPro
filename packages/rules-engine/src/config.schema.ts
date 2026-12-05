import { z } from 'zod';
import { DEFAULT_CH_PENALTY, ENDURO_TIEBREAKS, type EnduroConfigV1, type MotocrossConfigV1, type RaceConfig, START_TYPES, TIEBREAKS } from './config.js';

/**
 * Validação da configuração da prova (entrada da API e leitura do banco).
 * Limites existem para pegar erro de digitação (ex.: 200 minutos em vez de 20), não para engessar.
 */

const MINUTE = 60_000;

const ms = (label: string, max: number, maxLabel: string) =>
  z
    .number(`Informe ${label}.`)
    .int(`Use um número inteiro de milissegundos para ${label}.`)
    .min(0, `${label[0]?.toUpperCase()}${label.slice(1)} não pode ser negativa.`)
    .max(max, `Use no máximo ${maxLabel}.`);

const finishSchema = z.discriminatedUnion(
  'type',
  [
    z.object({
      type: z.literal('TIME_PLUS_LAPS'),
      durationMs: ms('a duração', 3 * 60 * MINUTE, '3 horas').min(MINUTE, 'Use pelo menos 1 minuto de duração.'),
      extraLaps: z.number('Informe as voltas extras.').int('Use um número inteiro.').min(0, 'Use 0 ou mais.').max(10, 'Use no máximo 10 voltas extras.'),
    }),
    z.object({
      type: z.literal('FIXED_LAPS'),
      laps: z.number('Informe o número de voltas.').int('Use um número inteiro.').min(1, 'Use pelo menos 1 volta.').max(200, 'Use no máximo 200 voltas.'),
    }),
  ],
  'Escolha como a bateria termina.',
);

const pointsSchema = z
  .array(z.number().int('Use pontos inteiros.').min(0, 'Pontos não podem ser negativos.').max(1000, 'Use no máximo 1000 pontos.'), 'Informe a tabela de pontos.')
  .min(1, 'Informe os pontos de pelo menos o 1º lugar.')
  .max(100, 'Use no máximo 100 posições na tabela.')
  // Posição melhor nunca vale menos que a de trás (pegaria um 2º lugar valendo mais que o 1º).
  .refine((p) => p.every((v, i) => i === 0 || v <= p[i - 1]!), 'Cada posição deve valer o mesmo ou menos que a anterior.');

const motocrossObject = z.object({
  schemaVersion: z.literal(1, 'Versão de configuração não suportada.'),
  modality: z.literal('MOTOCROSS', 'Modalidade não suportada nesta versão.'),
  start: z.enum(START_TYPES, 'Escolha o tipo de largada.'),
  finish: finishSchema,
  heatsPerCategory: z.number('Informe o número de baterias.').int('Use um número inteiro.').min(1, 'Use pelo menos 1 bateria.').max(10, 'Use no máximo 10 baterias.'),
  minLapMs: ms('a volta mínima', 30 * MINUTE, '30 minutos'),
  defaultPenaltyMs: ms('a penalidade padrão', 10 * MINUTE, '10 minutos'),
  minLeaderLapsPct: z.number('Informe o percentual mínimo.').int('Use um número inteiro.').min(0, 'Use de 0 a 100.').max(100, 'Use de 0 a 100.'),
  points: pointsSchema,
  tiebreak: z.enum(TIEBREAKS, 'Escolha o critério de desempate.'),
});

const specialSchema = z.object({
  key: z.string('Especial sem chave.').regex(/^es_[a-z0-9]{8}$/, 'Chave de especial inválida.'),
  name: z.string('Informe o nome da especial.').trim().min(1, 'Informe o nome da especial.').max(20, 'Use no máximo 20 caracteres no nome.'),
});

const controlSchema = z.object({
  key: z.string('CH sem chave.').regex(/^ch_[a-z0-9]{8}$/, 'Chave de CH inválida.'),
  name: z.string('Informe o nome do CH.').trim().min(1, 'Informe o nome do CH.').max(20, 'Use no máximo 20 caracteres no nome.'),
  idealOffsetMinutes: z
    .number('Informe o tempo ideal do CH.')
    .int('Use minutos inteiros no tempo ideal do CH.')
    .min(0, 'O tempo ideal do CH não pode ser negativo.')
    .max(1440, 'Use no máximo 24 horas no tempo ideal do CH.'),
});

const chPenaltySchema = z.object({
  latePerMinuteMs: z
    .number('Informe a penalidade por minuto de atraso.')
    .int('Use um número inteiro de milissegundos na penalidade de atraso.')
    .min(0, 'A penalidade de atraso não pode ser negativa.')
    .max(600_000, 'Use no máximo 10 minutos por minuto de atraso.'),
  earlyPerMinuteMs: z
    .number('Informe a penalidade por minuto de adiantamento.')
    .int('Use um número inteiro de milissegundos na penalidade de adiantamento.')
    .min(0, 'A penalidade de adiantamento não pode ser negativa.')
    .max(600_000, 'Use no máximo 10 minutos por minuto de adiantamento.'),
  toleranceMinutes: z
    .number('Informe a tolerância.')
    .int('Use minutos inteiros na tolerância.')
    .min(0, 'A tolerância não pode ser negativa.')
    .max(60, 'Use no máximo 60 minutos de tolerância.'),
  maxLateMinutes: z
    .number('Informe o atraso máximo.')
    .int('Use minutos inteiros no atraso máximo.')
    .min(1, 'O atraso máximo precisa ser de pelo menos 1 minuto.')
    .max(1440, 'Use no máximo 24 horas de atraso máximo.')
    .nullable(),
});

const enduroObject = z
  .object({
  schemaVersion: z.literal(1, 'Versão de configuração não suportada.'),
  modality: z.literal('ENDURO', 'Modalidade não suportada nesta versão.'),
  specials: z
    .array(specialSchema, 'Informe as especiais.')
    .min(1, 'Informe pelo menos 1 especial.')
    .max(30, 'Use no máximo 30 especiais.')
    .superRefine((list, ctx) => {
      if (new Set(list.map((s) => s.key)).size !== list.length) {
        ctx.addIssue({ code: 'custom', message: 'As chaves das especiais devem ser diferentes.' });
      }
      if (new Set(list.map((s) => s.name.toLowerCase())).size !== list.length) {
        ctx.addIssue({ code: 'custom', message: 'Os nomes das especiais devem ser diferentes.' });
      }
    }),
  controls: z
    .array(controlSchema, 'Informe os CH.')
    .max(30, 'Use no máximo 30 CH.')
    .superRefine((list, ctx) => {
      if (new Set(list.map((c) => c.key)).size !== list.length) {
        ctx.addIssue({ code: 'custom', message: 'As chaves dos CH devem ser diferentes.' });
      }
      for (let i = 1; i < list.length; i++) {
        if (list[i]!.idealOffsetMinutes < list[i - 1]!.idealOffsetMinutes) {
          ctx.addIssue({ code: 'custom', message: 'Os tempos ideais dos CH precisam estar em ordem crescente.' });
          break;
        }
      }
    })
    .default([]),
  chPenalty: chPenaltySchema.default({ ...DEFAULT_CH_PENALTY }),
  points: pointsSchema,
  tiebreak: z.enum(ENDURO_TIEBREAKS, 'Escolha o critério de desempate.'),
})
  .superRefine((cfg, ctx) => {
    // Especiais e CH dividem o mesmo conjunto de nomes (sem diferenciar maiúsculas).
    const names = [...cfg.specials.map((s) => s.name), ...cfg.controls.map((c) => c.name)].map((n) => n.toLowerCase());
    if (new Set(names).size !== names.length) {
      ctx.addIssue({ code: 'custom', path: ['controls'], message: 'Os nomes das especiais e dos CH devem ser diferentes.' });
    }
  });



export const motocrossConfigSchema: z.ZodType<MotocrossConfigV1> = motocrossObject;
export const enduroConfigSchema: z.ZodType<EnduroConfigV1> = enduroObject;

/** União discriminada por `modality`: cada modalidade mantém os caminhos de erro por campo. */
export const raceConfigSchema = z.discriminatedUnion('modality', [motocrossObject, enduroObject], {
  error: 'Modalidade não suportada nesta versão.',
}) as unknown as z.ZodType<RaceConfig>;
