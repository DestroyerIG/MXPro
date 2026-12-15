import { describe, expect, it } from 'vitest';
import { MAX_MUSIC_BYTES, musicFileProblem } from './music-defaults.js';
import { createMusicTrackSchema } from './music.js';

describe('arquivo de música', () => {
  it.each([
    ['Rock.mp3', 10, null],
    ['ROCK.MP3', MAX_MUSIC_BYTES, null],
    ['som.wav', 10, 'Envie um arquivo MP3.'],
    ['a.mp3', 0, 'O arquivo está vazio.'],
    ['a.mp3', MAX_MUSIC_BYTES + 1, 'A música passa de 15 MB.'],
    [`${'x'.repeat(197)}.mp3`, 10, 'O nome do arquivo é longo demais (máximo de 200 caracteres).'],
  ])('%s com %i bytes: a tela e a API dizem o mesmo', (fileName, sizeBytes, problem) => {
    expect(musicFileProblem(fileName, sizeBytes)).toBe(problem);
    expect(createMusicTrackSchema.safeParse({ fileName, sizeBytes }).error?.issues[0]?.message ?? null).toBe(problem);
  });
});
