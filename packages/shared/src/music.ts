import { z } from 'zod';

/**
 * Músicas de fundo do telão (ADR 0015): uma lista geral, usada por todas as TVs com a música ligada.
 * O arquivo vai do navegador direto para o armazenamento; a API cria o endereço de envio e confere o resultado.
 */

export const MAX_MUSIC_TRACKS = 30;
export const MAX_MUSIC_BYTES = 15 * 1024 * 1024;

export const createMusicTrackSchema = z.object({
  fileName: z
    .string('Escolha um arquivo MP3.')
    .min(1, 'Escolha um arquivo MP3.')
    .max(200, 'O nome do arquivo é longo demais (máximo de 200 caracteres).')
    .regex(/\.mp3$/i, 'Envie um arquivo MP3.'),
  sizeBytes: z
    .int('Informe o tamanho do arquivo.')
    .min(1, 'O arquivo está vazio.')
    .max(MAX_MUSIC_BYTES, 'A música passa de 15 MB.'),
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

export interface MusicTrackDto {
  id: string;
  title: string;
  sizeBytes: number;
  /** Endereço público do MP3. */
  url: string;
}

export interface MusicLibraryDto {
  /** Falso = falta configurar o armazenamento no servidor. */
  configured: boolean;
  tracks: MusicTrackDto[];
}

export interface CreateMusicTrackResponse {
  id: string;
  /** Endereço temporário para o PUT do arquivo. */
  uploadUrl: string;
}
