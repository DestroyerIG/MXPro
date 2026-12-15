import { randomUUID } from 'node:crypto';
import type { MusicTrack, Prisma, PrismaClient } from '@mxpro/db';
import {
  type CreateMusicTrackResponse,
  MAX_MUSIC_BYTES,
  MAX_MUSIC_TRACKS,
  type MusicLibraryDto,
  type MusicTrackDto,
  createMusicTrackSchema,
  musicOrderSchema,
  updateMusicTrackSchema,
} from '@mxpro/shared';
import type { FastifyBaseLogger } from 'fastify';
import { AppError } from '../errors.ts';
import { type MusicStorage, isMp3 } from './music-storage.ts';

/**
 * Biblioteca de músicas do telão (ADR 0015). Enviar tem três passos: a API reserva a vaga e cria o endereço, o
 * navegador manda o arquivo direto para o armazenamento, e a API confere o arquivo antes de pôr na lista.
 * O armazenamento nunca é chamado com uma transação aberta (rede lenta seguraria o banco).
 */

export interface MusicContext {
  db: PrismaClient;
  storage: MusicStorage | null;
  log: Pick<FastifyBaseLogger, 'warn'>;
}

/** Mesma validade do endereço de envio: depois disso o arquivo não chega mais. */
const UPLOAD_TTL_MS = 2 * 60 * 60_000;

/** A auditoria exige um id: a ordem é da lista inteira, não de uma música. */
const LIBRARY_ID = '00000000-0000-0000-0000-000000000000';

const notFound = () => new AppError(404, 'MUSIC_NOT_FOUND', 'Música não encontrada. Atualize a página.');

function configured(storage: MusicStorage | null): MusicStorage {
  if (!storage) throw new AppError(409, 'MUSIC_NOT_CONFIGURED', 'Falta configurar o armazenamento de músicas no servidor.');
  return storage;
}

/** Serializa as alterações da lista: limite e ordem não mudam no meio. */
async function lockLibrary(tx: Prisma.TransactionClient): Promise<void> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('music:library'))`;
}

const toDto = (t: MusicTrack, storage: MusicStorage): MusicTrackDto => ({ id: t.id, title: t.title, sizeBytes: t.sizeBytes, url: storage.publicUrl(t.path) });

const findReady = (db: Prisma.TransactionClient) => db.musicTrack.findMany({ where: { status: 'READY' }, orderBy: [{ position: 'asc' }, { id: 'asc' }] });

/** Apaga arquivos sem deixar a falha chegar ao usuário: a lista já mudou, e sobra no máximo um arquivo sem uso. */
async function removeFiles({ storage, log }: MusicContext, paths: string[]): Promise<void> {
  if (!storage || paths.length === 0) return;
  try {
    await storage.remove(paths);
  } catch (err) {
    log.warn({ err, paths }, 'arquivo de música não foi apagado do armazenamento');
  }
}

/** Músicas prontas, na ordem de tocar. */
export async function readyTracks(db: PrismaClient, storage: MusicStorage | null): Promise<MusicTrackDto[]> {
  return storage ? (await findReady(db)).map((t) => toDto(t, storage)) : [];
}

export async function getLibrary({ db, storage }: MusicContext): Promise<MusicLibraryDto> {
  return { configured: storage !== null, tracks: await readyTracks(db, storage) };
}

/** Reserva a vaga e cria o endereço de envio. Aproveita para limpar envios abandonados. */
export async function createTrack(ctx: MusicContext, body: unknown, userId: string, now: Date): Promise<CreateMusicTrackResponse> {
  const storage = configured(ctx.storage);
  const { fileName, sizeBytes } = createMusicTrackSchema.parse(body ?? {});
  const title = fileName.replace(/\.mp3$/i, '').trim().slice(0, 80).trim() || 'Música';

  const { track, abandoned } = await ctx.db.$transaction(async (tx) => {
    await lockLibrary(tx);
    const abandoned = await tx.musicTrack.findMany({ where: { status: 'UPLOADING', createdAt: { lte: new Date(now.getTime() - UPLOAD_TTL_MS) } } });
    await tx.musicTrack.deleteMany({ where: { id: { in: abandoned.map((t) => t.id) } } });
    if ((await tx.musicTrack.count()) >= MAX_MUSIC_TRACKS) {
      throw new AppError(409, 'MUSIC_LIMIT', `O limite é de ${MAX_MUSIC_TRACKS} músicas. Remova alguma para enviar outra.`);
    }
    const track = await tx.musicTrack.create({ data: { title, path: `${randomUUID()}.mp3`, sizeBytes, position: 0, createdById: userId, createdAt: now } });
    return { track, abandoned };
  });

  await removeFiles(ctx, abandoned.map((t) => t.path));
  try {
    return { id: track.id, uploadUrl: await storage.createUploadUrl(track.path) };
  } catch (err) {
    await ctx.db.musicTrack.deleteMany({ where: { id: track.id } }); // não prende a vaga
    throw err;
  }
}

/** Confere o arquivo enviado e põe no fim da lista. Repetir não muda nada. */
export async function confirmTrack(ctx: MusicContext, id: string, userId: string): Promise<MusicTrackDto> {
  const storage = configured(ctx.storage);
  const pending = await ctx.db.musicTrack.findUnique({ where: { id } });
  if (!pending) throw notFound();
  if (pending.status === 'READY') return toDto(pending, storage);

  const file = await storage.inspect(pending.path);
  if (!file) throw new AppError(409, 'MUSIC_NOT_UPLOADED', 'O arquivo não chegou. Envie de novo.');
  if (file.sizeBytes > MAX_MUSIC_BYTES || !isMp3(file.head)) {
    await ctx.db.musicTrack.deleteMany({ where: { id, status: 'UPLOADING' } });
    await removeFiles(ctx, [pending.path]);
    throw new AppError(400, 'INVALID_MUSIC', 'Este arquivo não é um MP3 válido de até 15 MB.');
  }

  const track = await ctx.db.$transaction(async (tx) => {
    await lockLibrary(tx);
    const last = await tx.musicTrack.aggregate({ where: { status: 'READY' }, _max: { position: true } });
    // Condicional: dois pedidos de confirmação ao mesmo tempo, só um põe na lista.
    const { count } = await tx.musicTrack.updateMany({
      where: { id, status: 'UPLOADING' },
      data: { status: 'READY', sizeBytes: file.sizeBytes, position: (last._max.position ?? -1) + 1 },
    });
    if (count === 1) {
      const after = { title: pending.title, sizeBytes: file.sizeBytes };
      await tx.auditLog.create({ data: { entityType: 'music', entityId: id, action: 'music.create', after, userId } });
    }
    return tx.musicTrack.findUnique({ where: { id } });
  });
  if (!track) throw notFound();
  return toDto(track, storage);
}

export async function renameTrack(ctx: MusicContext, id: string, body: unknown, userId: string): Promise<MusicTrackDto> {
  const storage = configured(ctx.storage);
  const { title } = updateMusicTrackSchema.parse(body ?? {});
  return ctx.db.$transaction(async (tx) => {
    await lockLibrary(tx);
    const before = await tx.musicTrack.findFirst({ where: { id, status: 'READY' } });
    if (!before) throw notFound();
    if (before.title === title) return toDto(before, storage);
    const updated = await tx.musicTrack.update({ where: { id }, data: { title } });
    await tx.auditLog.create({ data: { entityType: 'music', entityId: id, action: 'music.update', before: { title: before.title }, after: { title }, userId } });
    return toDto(updated, storage);
  });
}

/** Grava a nova ordem. A lista tem que ser a atual: outra pessoa pode ter enviado ou removido no meio tempo. */
export async function reorderTracks(ctx: MusicContext, body: unknown, userId: string): Promise<MusicLibraryDto> {
  configured(ctx.storage);
  const { trackIds } = musicOrderSchema.parse(body ?? {});
  await ctx.db.$transaction(async (tx) => {
    await lockLibrary(tx);
    const before = (await findReady(tx)).map((t) => t.id);
    if (before.length !== trackIds.length || !trackIds.every((id) => before.includes(id))) {
      throw new AppError(409, 'MUSIC_LIST_CHANGED', 'A lista de músicas mudou. Confira e ordene de novo.');
    }
    if (before.join() === trackIds.join()) return;
    for (const [position, id] of trackIds.entries()) await tx.musicTrack.update({ where: { id }, data: { position } });
    await tx.auditLog.create({ data: { entityType: 'music', entityId: LIBRARY_ID, action: 'music.order', before, after: trackIds, userId } });
  });
  return getLibrary(ctx);
}

export async function removeTrack(ctx: MusicContext, id: string, userId: string): Promise<void> {
  const track = await ctx.db.$transaction(async (tx) => {
    await lockLibrary(tx);
    const track = await tx.musicTrack.findUnique({ where: { id } });
    if (!track) throw notFound();
    await tx.musicTrack.delete({ where: { id } });
    // Envio que falhou nunca esteve na lista: só libera a vaga.
    if (track.status === 'READY') {
      const before = { title: track.title, sizeBytes: track.sizeBytes };
      await tx.auditLog.create({ data: { entityType: 'music', entityId: id, action: 'music.remove', before, userId } });
    }
    return track;
  });
  await removeFiles(ctx, [track.path]);
}
