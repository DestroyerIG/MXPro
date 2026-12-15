/**
 * Músicas do telão (ADR 0015) SEM depender do Zod: o front importa daqui sem levar a biblioteca de validação
 * (mesma ideia de `events-defaults.ts`).
 */

export const MAX_MUSIC_TRACKS = 30;
export const MAX_MUSIC_BYTES = 15 * 1024 * 1024;
export const MAX_MUSIC_FILE_NAME = 200;

export const MUSIC_FILE_MESSAGES = {
  type: 'Envie um arquivo MP3.',
  name: `O nome do arquivo é longo demais (máximo de ${MAX_MUSIC_FILE_NAME} caracteres).`,
  empty: 'O arquivo está vazio.',
  size: 'A música passa de 15 MB.',
} as const;

/** Por que o arquivo não serve, antes de gastar o envio; null = pode enviar. A API confere de novo. */
export function musicFileProblem(fileName: string, sizeBytes: number): string | null {
  if (fileName.length > MAX_MUSIC_FILE_NAME) return MUSIC_FILE_MESSAGES.name;
  if (!/\.mp3$/i.test(fileName)) return MUSIC_FILE_MESSAGES.type;
  if (sizeBytes < 1) return MUSIC_FILE_MESSAGES.empty;
  return sizeBytes > MAX_MUSIC_BYTES ? MUSIC_FILE_MESSAGES.size : null;
}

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
