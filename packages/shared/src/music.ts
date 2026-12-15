import { z } from 'zod';
import { MAX_MUSIC_BYTES, MAX_MUSIC_FILE_NAME, MAX_MUSIC_TRACKS, MUSIC_FILE_MESSAGES } from './music-defaults.js';

export * from './music-defaults.js';

/**
 * Músicas de fundo do telão (ADR 0015): uma lista geral, usada por todas as TVs com a música ligada.
 * O arquivo vai do navegador direto para o armazenamento; a API cria o endereço de envio e confere o resultado.
 */

export const createMusicTrackSchema = z.object({
  fileName: z.string(MUSIC_FILE_MESSAGES.type).max(MAX_MUSIC_FILE_NAME, MUSIC_FILE_MESSAGES.name).regex(/\.mp3$/i, MUSIC_FILE_MESSAGES.type),
  sizeBytes: z.int('Informe o tamanho do arquivo.').min(1, MUSIC_FILE_MESSAGES.empty).max(MAX_MUSIC_BYTES, MUSIC_FILE_MESSAGES.size),
});
export type CreateMusicTrackRequest = z.input<typeof createMusicTrackSchema>;

export const updateMusicTrackSchema = z.object({
  title: z.string('Dê um título para a música.').trim().min(1, 'Dê um título para a música.').max(80, 'Use no máximo 80 caracteres.'),
});
export type UpdateMusicTrackRequest = z.input<typeof updateMusicTrackSchema>;

/** A lista inteira, na nova ordem. */
export const musicOrderSchema = z.object({
  trackIds: z
    .array(z.uuid('Música inválida.'))
    .max(MAX_MUSIC_TRACKS, `Use no máximo ${MAX_MUSIC_TRACKS} músicas.`)
    .refine((ids) => new Set(ids).size === ids.length, 'A lista tem música repetida.'),
});
export type MusicOrderRequest = z.input<typeof musicOrderSchema>;
