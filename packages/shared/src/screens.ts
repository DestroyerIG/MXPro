import { z } from 'zod';

/**
 * Telões conectados por código de pareamento (ADR 0013). A TV abre /telao, recebe um token secreto e mostra
 * um código de 4 números; a equipe digita o código no painel (Telões) e escolhe o evento e a categoria.
 */

/** Quanto tempo o código mostrado na TV vale. Depois a TV pede outro sozinha. */
export const SCREEN_PAIRING_TTL_MIN = 10;
/** TV que não pergunta há mais que isto aparece como "sem sinal" no painel (ela pergunta a cada 10 s). */
export const SCREEN_ONLINE_WINDOW_MS = 45_000;
/** Cabeçalho com o token da TV (fora da URL: não vai para os logs). */
export const SCREEN_TOKEN_HEADER = 'x-screen-token';

const name = z
  .string('Dê um nome para a TV.')
  .trim()
  .min(1, 'Dê um nome para a TV (ex.: TV da largada).')
  .max(40, 'Use no máximo 40 caracteres.');
const eventId = z.uuid('Escolha o evento.');
/** Categoria do catálogo; nulo = todas, em rodízio. */
const categoryId = z.uuid('Escolha a categoria.').nullable();

export const pairScreenSchema = z.object({
  code: z
    .string('Digite o código que aparece na TV.')
    .trim()
    .regex(/^\d{4}$/, 'Digite os 4 números que aparecem na TV.'),
  name,
  eventId,
  categoryId,
});
export type PairScreenRequest = z.input<typeof pairScreenSchema>;

export const updateScreenSchema = z.object({ name, eventId, categoryId });
export type UpdateScreenRequest = z.input<typeof updateScreenSchema>;

/** Resposta da TV ao pedir um código (o token só aparece aqui). */
export interface CreateScreenResponse {
  token: string;
  code: string;
  /** ISO 8601. */
  expiresAt: string;
}

/** O que a TV deve mostrar: o código (aguardando) ou o telão escolhido no painel. */
export type ScreenStateDto =
  | { status: 'PENDING'; code: string; expiresAt: string }
  | { status: 'PAIRED'; name: string; eventId: string | null; categoryId: string | null };

/** TV conectada, como aparece no painel. */
export interface ScreenDto {
  id: string;
  name: string;
  eventId: string | null;
  eventName: string | null;
  categoryId: string | null;
  categoryName: string | null;
  /** Perguntou o que mostrar há pouco (ver SCREEN_ONLINE_WINDOW_MS). */
  online: boolean;
  /** ISO 8601. */
  lastSeenAt: string;
}
