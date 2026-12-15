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
/** Cabeçalho em que a TV conta como está o som: `playing`, `blocked` ou `error` (ausente = sem música). */
export const SCREEN_SOUND_HEADER = 'x-screen-sound';
/** BLOCKED = o navegador da TV só toca depois de alguém apertar uma tecla do controle. */
export const SCREEN_SOUND_STATUSES = ['PLAYING', 'BLOCKED', 'ERROR'] as const;
export type ScreenSoundStatus = (typeof SCREEN_SOUND_STATUSES)[number];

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

/** Música de fundo de uma TV (ADR 0015). */
export const updateScreenSoundSchema = z.object({
  musicEnabled: z.boolean('Informe se a música fica ligada.'),
  musicVolume: z.int('Informe o volume de 0 a 100.').min(0, 'O volume vai de 0 a 100.').max(100, 'O volume vai de 0 a 100.'),
});
export type UpdateScreenSoundRequest = z.input<typeof updateScreenSoundSchema>;

/** Resposta da TV ao pedir um código (o token só aparece aqui). */
export interface CreateScreenResponse {
  token: string;
  code: string;
  /** ISO 8601. */
  expiresAt: string;
}

/** O que a TV toca, na ordem. */
export interface ScreenMusicDto {
  /** 0 a 100. */
  volume: number;
  tracks: { id: string; url: string }[];
}

/** O que a TV deve mostrar: o código (aguardando) ou o telão escolhido no painel. */
export type ScreenStateDto =
  | { status: 'PENDING'; code: string; expiresAt: string }
  | { status: 'PAIRED'; name: string; eventId: string | null; categoryId: string | null; /** Ausente = sem música. */ music?: ScreenMusicDto };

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
  musicEnabled: boolean;
  /** 0 a 100. */
  musicVolume: number;
  /** Contada pela TV na última pergunta; nula = não está tocando nem tentando. */
  soundStatus: ScreenSoundStatus | null;
}

/** Resposta de GET /api/screens. */
export interface ScreenListDto {
  screens: ScreenDto[];
  /** Músicas prontas para tocar (a secretaria não vê a biblioteca, mas precisa saber se há música). */
  musicTrackCount: number;
}
