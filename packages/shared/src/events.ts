import { z } from 'zod';
import { BRAZIL_STATES, DEFAULT_TIME_ZONE, EVENT_STATUSES } from './events-defaults.js';

export * from './events-defaults.js';

/**
 * Validação de campeonatos e eventos (entrada da API). Mensagens em português, por campo.
 * Datas do calendário em "AAAA-MM-DD"; instantes (janela de inscrição) em ISO 8601 com fuso.
 */

const name = (max: number) =>
  z
    .string('Informe o nome.')
    .trim()
    .min(3, 'Use pelo menos 3 caracteres.')
    .max(max, `Use no máximo ${max} caracteres.`);

const text = (label: string, max: number) =>
  z
    .string(`Informe ${label}.`)
    .trim()
    .min(2, `Informe ${label}.`)
    .max(max, `Use no máximo ${max} caracteres.`);

const calendarDate = (label: string) =>
  z.iso
    // abort: data malformada já para aqui (sem um segundo erro de intervalo).
    .date({ message: `Informe ${label} no formato AAAA-MM-DD.`, abort: true })
    .refine((d) => d >= '2000-01-01' && d <= '2100-12-31', 'Use uma data entre 2000 e 2100.');

const instant = z.iso.datetime({ offset: true, message: 'Use data e hora no formato ISO 8601 (ex.: 2027-01-15T09:00:00-03:00).' });

function isValidTimeZone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat('pt-BR', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

export const championshipInputSchema = z.object({
  name: name(120),
  season: z
    .number('Informe a temporada (ano).')
    .int('Use um ano, ex.: 2027.')
    .min(2000, 'Use um ano entre 2000 e 2100.')
    .max(2100, 'Use um ano entre 2000 e 2100.'),
});
export type ChampionshipInput = z.input<typeof championshipInputSchema>;

/** Campos de um evento, sem as regras que cruzam campos (usado também como base do PATCH). */
const eventFields = {
  name: name(120),
  championshipId: z.uuid('Campeonato inválido.').nullable(),
  stageNumber: z.number('Informe o número da etapa.').int('Use um número inteiro.').min(1, 'Use 1 ou mais.').max(99, 'Use até 99.').nullable(),
  startDate: calendarDate('a data de início'),
  endDate: calendarDate('a data de término'),
  timeZone: z.string().refine(isValidTimeZone, 'Fuso horário inválido.'),
  venue: text('o local', 120),
  city: text('a cidade', 80),
  state: z.string('Informe a UF.').trim().toUpperCase().pipe(z.enum(BRAZIL_STATES, 'UF inválida.')),
  registrationOpensAt: instant.nullable(),
  registrationClosesAt: instant.nullable(),
  registrationClosedEarly: z.boolean(),
};

/** Regras entre campos: valem na criação e no resultado final de uma edição. */
function eventRules<T extends z.ZodType<{
  championshipId: string | null;
  stageNumber: number | null;
  startDate: string;
  endDate: string;
  registrationOpensAt: string | null;
  registrationClosesAt: string | null;
}>>(schema: T) {
  return schema
    .refine((e) => e.endDate >= e.startDate, { path: ['endDate'], message: 'O término não pode ser antes do início.' })
    .refine((e) => e.stageNumber === null || e.championshipId !== null, {
      path: ['stageNumber'],
      message: 'Número de etapa só existe dentro de um campeonato.',
    })
    .refine(
      (e) =>
        !e.registrationOpensAt ||
        !e.registrationClosesAt ||
        new Date(e.registrationClosesAt) > new Date(e.registrationOpensAt),
      { path: ['registrationClosesAt'], message: 'O encerramento das inscrições precisa ser depois da abertura.' },
    );
}

/** Corpo de POST /api/events. Opcionais ganham valor padrão; o evento nasce como rascunho. */
export const createEventSchema = eventRules(
  z.object({
    ...eventFields,
    championshipId: eventFields.championshipId.default(null),
    stageNumber: eventFields.stageNumber.default(null),
    timeZone: eventFields.timeZone.default(DEFAULT_TIME_ZONE),
    registrationOpensAt: eventFields.registrationOpensAt.default(null),
    registrationClosesAt: eventFields.registrationClosesAt.default(null),
    registrationClosedEarly: eventFields.registrationClosedEarly.default(false),
  }),
);
export type CreateEventRequest = z.input<typeof createEventSchema>;
export type EventInput = z.output<typeof createEventSchema>;

/** Corpo de PATCH /api/events/:id: só os campos enviados mudam. */
// strictObject: campo desconhecido é erro (evita achar que salvou algo que a API ignorou).
export const updateEventSchema = z.strictObject(eventFields).partial();
export type UpdateEventRequest = z.input<typeof updateEventSchema>;

/** Validação do evento COMPLETO depois de aplicar a edição (as regras entre campos valem no resultado). */
export const eventSchema = eventRules(z.object(eventFields));

/** Filtros de GET /api/events. */
export const eventListQuerySchema = z.object({
  status: z.enum(EVENT_STATUSES, 'Status inválido.').optional(),
  championshipId: z.uuid('Campeonato inválido.').optional(),
});

export const cancelEventSchema = z.object({
  reason: z.string().trim().max(500, 'Use no máximo 500 caracteres.').optional(),
});

// ─── Exclusão do evento com tudo o que ele tem (ADR 0011) ───────────────────────────────────

/**
 * Corpo de DELETE /api/events/:id. O nome digitado é comparado com o do evento (com `trim()`,
 * diferenciando maiúsculas) no servidor; diferente → `400 EVENT_NAME_MISMATCH`.
 */
export const deleteEventSchema = z.object({
  confirmName: z
    .string('Digite o nome do evento para confirmar.')
    .trim()
    .min(1, 'Digite o nome do evento para confirmar.')
    .max(200, 'Use no máximo 200 caracteres.'),
});
export type DeleteEventRequest = z.input<typeof deleteEventSchema>;

/** Confere o nome digitado para excluir (mesma regra no front e na API). */
export const deleteConfirmationMatches = (eventName: string, typed: string): boolean => typed.trim() === eventName.trim();

/** Resposta de GET /api/events/:id/deletion-summary: o que a exclusão vai apagar (contagens inteiras). */
export interface EventDeletionSummaryDto {
  eventName: string;
  categories: number;
  heats: number;
  registrations: number;
  payments: number;
  paidPayments: number;
  pendingPayments: number;
  timingEvents: number;
  enduroTimes: number;
  officialResults: number;
  championshipName: string | null;
}

// ─── Patrocinadores do evento (telão e página pública) ──────────────────────────────────────

export const MAX_EVENT_SPONSORS = 20;

export const sponsorInputSchema = z
  .object({
    name: z.string('Informe o nome do patrocinador.').trim().min(1, 'Informe o nome do patrocinador.').max(80, 'Use no máximo 80 caracteres.'),
    /** Imagem enviada antes por `POST /events/:id/sponsor-images`. */
    imageId: z.uuid('Envie a imagem do logo.').optional(),
    /**
     * Endereço https do logo: só para manter patrocinadores cadastrados antes do envio de arquivo.
     * Só https: logo em http seria bloqueado como "conteúdo misto" na página segura.
     */
    logoUrl: z
      .string('Informe o endereço do logo.')
      .max(500, 'Use no máximo 500 caracteres.')
      .pipe(z.url({ protocol: /^https$/, message: 'Use um endereço que comece com https://.' }))
      .optional(),
  })
  .refine((s) => (s.imageId === undefined) !== (s.logoUrl === undefined), { message: 'Envie a imagem do logo.', path: ['imageId'] });
export type SponsorInput = z.input<typeof sponsorInputSchema>;

/** Corpo do PUT: a lista inteira, na ordem de exibição. */
export const sponsorsUpdateSchema = z.object({
  sponsors: z.array(sponsorInputSchema).max(MAX_EVENT_SPONSORS, `Use no máximo ${MAX_EVENT_SPONSORS} patrocinadores.`),
});

/** Opções do telão do evento (só o organizador altera). */
export const boardSettingsSchema = z.object({
  /** Evento com motocross e Enduro: entre baterias, alterna a última bateria encerrada e o Enduro. */
  alternatesEnduro: z.boolean('Informe se o telão alterna com o Enduro.'),
});
export type BoardSettingsDto = z.infer<typeof boardSettingsSchema>;

export interface EventSponsorDto {
  id: string;
  name: string;
  /** Endereço antigo (cadastro por link); null quando o logo é arquivo enviado. */
  logoUrl: string | null;
  /** Imagem enviada; null no cadastro antigo por link. */
  imageId: string | null;
  /** Versão da imagem para a URL (`?v=`), 16 primeiros hex do sha256. */
  imageVersion: string | null;
  position: number;
}

/** Resposta do envio de uma imagem de patrocinador. */
export interface SponsorImageDto {
  imageId: string;
  imageVersion: string;
}

// ─── Logo do evento (ADR 0012) ──────────────────────────────────────────────────────────────

/** Tamanho máximo da imagem já decodificada (1 MB). */
export const EVENT_LOGO_MAX_BYTES = 1_048_576;
/** Formatos aceitos. SVG fica de fora de propósito (pode carregar script). */
export const EVENT_LOGO_TYPES = ['image/png', 'image/jpeg', 'image/webp'] as const;
export type EventLogoType = (typeof EVENT_LOGO_TYPES)[number];

export const EVENT_LOGO_ERROR_MESSAGE = 'Envie uma imagem PNG, JPG ou WebP de até 1 MB.';

/** Corpo de PUT /api/events/:id/logo: a imagem em base64 (sem o prefixo `data:`). */
export const uploadEventLogoSchema = z.object({
  contentType: z.enum(EVENT_LOGO_TYPES, EVENT_LOGO_ERROR_MESSAGE),
  dataBase64: z.string(EVENT_LOGO_ERROR_MESSAGE).min(1, EVENT_LOGO_ERROR_MESSAGE),
});
export type UploadEventLogoRequest = z.input<typeof uploadEventLogoSchema>;
