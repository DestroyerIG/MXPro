import { z } from 'zod';
import type { MotocrossConfigV1, TimingEventType } from '@mxpro/rules-engine';
import type { HeatStatus } from './events-defaults.js';

/** Contratos da cronometragem (fase 5): o que o tablet envia, o que a API devolve. */

// `satisfies` garante que só existem tipos do motor; o tipo auxiliar abaixo falha na compilação
// se o motor ganhar um tipo novo que a lista não tenha (as duas listas ficam em sincronia).
export const TIMING_EVENT_TYPES = ['LAP_PASS', 'PENALTY', 'DSQ', 'UNDO', 'FINISH_FLAG', 'HEAT_START', 'LINK'] as const satisfies readonly TimingEventType[];
type MissingTimingTypes = Exclude<TimingEventType, (typeof TIMING_EVENT_TYPES)[number]>;
const _allTypesListed: [MissingTimingTypes] extends [never] ? true : never = true;
void _allTypesListed;

export const TIMING_EVENT_SOURCES = ['MANUAL', 'TRANSPONDER'] as const;

/** Máximo de eventos por lote de sincronização. */
export const TIMING_BATCH_MAX = 200;

/** Maior horário aceito num evento (ano 9999). */
export const MAX_DEVICE_TIMESTAMP = Date.UTC(9999, 11, 31, 23, 59, 59, 999);

export const timingEventSchema = z
  .object({
    /** UUID gerado no cliente: é a chave de idempotência do servidor. */
    id: z.uuid('Evento inválido.'),
    heatId: z.uuid('Bateria inválida.'),
    registrationId: z.uuid('Inscrição inválida.').nullable(),
    type: z.enum(TIMING_EVENT_TYPES),
    /**
     * Momento do toque em ms desde 1970 (inteiro). Teto: 31/12/9999 23:59:59.999 UTC. Acima disso o ano tem
     * 5 dígitos e o Postgres/Prisma falham (500), o que travaria a fila inteira da bateria no tablet.
     */
    deviceTimestamp: z.number().int('O tempo deve ser inteiro (ms).').min(0).max(MAX_DEVICE_TIMESTAMP, 'Tempo fora do intervalo válido.'),
    source: z.enum(TIMING_EVENT_SOURCES),
    deviceId: z.string().min(1).max(64),
    createdById: z.uuid(),
    payload: z.object({
      penaltyMs: z.number().int().positive().optional(),
      undoneEventId: z.uuid().optional(),
      reason: z.string().max(200).optional(),
      raceNumber: z.string().regex(/^\d{1,5}$/, 'Use de 1 a 5 dígitos.').optional(),
      configVersionIds: z.array(z.uuid()).optional(),
      linkedEventIds: z.array(z.uuid()).min(1).max(200).optional(),
    }),
  })
  .superRefine((e, ctx) => {
    if (e.type === 'PENALTY' && e.payload.penaltyMs === undefined) {
      ctx.addIssue({ code: 'custom', path: ['payload', 'penaltyMs'], message: 'Informe o tempo da penalidade.' });
    }
    if (e.type === 'UNDO' && e.payload.undoneEventId === undefined) {
      ctx.addIssue({ code: 'custom', path: ['payload', 'undoneEventId'], message: 'Informe o evento desfeito.' });
    }
    // LINK é compensatório: atribui passagens "fora da lista" a uma inscrição, sempre com motivo.
    if (e.type === 'LINK') {
      if (e.registrationId === null) ctx.addIssue({ code: 'custom', path: ['registrationId'], message: 'Informe a inscrição do vínculo.' });
      if (e.payload.linkedEventIds === undefined) ctx.addIssue({ code: 'custom', path: ['payload', 'linkedEventIds'], message: 'Informe as passagens vinculadas.' });
      if (!e.payload.reason?.trim()) ctx.addIssue({ code: 'custom', path: ['payload', 'reason'], message: 'Informe o motivo.' });
    }
    // Sem inscrição só vale para eventos da bateria toda, para desfazer um deles (UNDO de HEAT_START/
    // FINISH_FLAG não tem piloto) ou piloto "fora da lista" (traz o nº).
    const batchWide = e.type === 'HEAT_START' || e.type === 'FINISH_FLAG' || e.type === 'UNDO';
    if (e.registrationId === null && !batchWide && e.payload.raceNumber === undefined) {
      ctx.addIssue({ code: 'custom', path: ['registrationId'], message: 'Informe a inscrição ou o número de largada.' });
    }
  });
export type TimingEventDto = z.infer<typeof timingEventSchema>;

export const timingBatchSchema = z.object({
  events: z.array(timingEventSchema).min(1).max(TIMING_BATCH_MAX, `Envie no máximo ${TIMING_BATCH_MAX} eventos por lote.`),
});
export type TimingBatchRequest = z.infer<typeof timingBatchSchema>;

export type TimingRejectCode = 'INVALID' | 'WRONG_HEAT' | 'NOT_IN_HEAT' | 'WRONG_USER';
export interface TimingWarning {
  code: 'HEAT_CANCELED' | 'CONFIG_CHANGED';
  message: string;
}

export interface TimingSyncResponse {
  accepted: string[];
  rejected: { id: string; code: TimingRejectCode }[];
  warnings: TimingWarning[];
  serverNow: number;
}

export interface TimingEventsPage {
  events: (TimingEventDto & { serverReceivedAt: number })[];
  nextCursor: string | null;
  serverNow: number;
}

export interface TimekeepingHeatDto {
  id: string;
  name: string;
  eventId: string;
  eventName: string;
  scheduledAt: string | null;
  status: HeatStatus;
  categoryNames: string[];
  gridReady: boolean;
}

/** Tudo que o tablet baixa para operar offline. */
export interface HeatPackDto {
  heat: TimekeepingHeatDto & { timeZone: string };
  entries: { registrationId: string; raceNumber: string; pilotName: string; categoryId: string; eventCategoryId: string }[];
  categories: { eventCategoryId: string; name: string; configVersionId: string; config: MotocrossConfigV1 }[];
  serverNow: number;
}
