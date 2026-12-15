import { randomInt } from 'node:crypto';
import { Prisma, type PrismaClient } from '@mxpro/db';
import {
  type CreateScreenResponse,
  SCREEN_ONLINE_WINDOW_MS,
  SCREEN_PAIRING_TTL_MIN,
  SCREEN_SOUND_STATUSES,
  type ScreenDto,
  type ScreenListDto,
  type ScreenSoundStatus,
  type ScreenStateDto,
  pairScreenSchema,
  updateScreenSchema,
  updateScreenSoundSchema,
} from '@mxpro/shared';
import { generateSessionToken, hashSessionToken } from '../auth/session-token.ts';
import { AppError } from '../errors.ts';
import { fieldError } from '../events/event-guard.ts';
import type { MusicStorage } from '../music/music-storage.ts';
import { readyTracks } from '../music/music.service.ts';

/**
 * Telões por código de pareamento (ADR 0013). A TV só tem um token aleatório (o mesmo padrão da sessão: só o
 * SHA-256 no banco) e só lê o que mostrar; quem escolhe evento e categoria é a equipe logada no painel.
 */

const PAIRING_TTL_MS = SCREEN_PAIRING_TTL_MIN * 60_000;
/** 32 bytes em base64url = 43 caracteres. Qualquer outra coisa nem chega ao banco. */
const TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;
/** Tentativas de sortear um código livre (são 10 mil; com poucas TVs aguardando, a 1ª quase sempre serve). */
const CODE_ATTEMPTS = 20;
/** Só evento público aparece no telão (o ao vivo dá 404 nos outros). */
const SHOWABLE = ['PUBLISHED', 'FINISHED'] as const;

/** TV desconhecida, desconectada ou com código vencido: a TV apaga o token e pede um código novo. */
export const screenNotFound = () => new AppError(404, 'SCREEN_NOT_FOUND', 'TV não encontrada. Ela vai mostrar um código novo.');

const isUniqueViolation = (err: unknown) => err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002';

/** TV pede um código: apaga os códigos vencidos e sorteia um livre. O token só aparece nesta resposta. */
export async function createScreen(db: PrismaClient, now: Date): Promise<CreateScreenResponse> {
  await db.screen.deleteMany({ where: { pairedAt: null, pairingExpiresAt: { lte: now } } });
  const token = generateSessionToken();
  const expiresAt = new Date(now.getTime() + PAIRING_TTL_MS);
  for (let attempt = 0; attempt < CODE_ATTEMPTS; attempt++) {
    const code = String(randomInt(0, 10_000)).padStart(4, '0');
    try {
      await db.screen.create({
        data: { tokenHash: hashSessionToken(token), pairingCode: code, pairingExpiresAt: expiresAt, lastSeenAt: now },
      });
      return { token, code, expiresAt: expiresAt.toISOString() };
    } catch (err) {
      if (!isUniqueViolation(err)) throw err; // código em uso por outra TV aguardando: sorteia de novo
    }
  }
  throw new AppError(503, 'TRY_AGAIN', 'Não foi possível gerar o código agora. Tente de novo.');
}

const soundStatusOf = (value: string | null | undefined): ScreenSoundStatus | null =>
  SCREEN_SOUND_STATUSES.find((s) => s === value?.toUpperCase()) ?? null;

/**
 * O que a TV deve mostrar e tocar. Também marca a TV como vista agora ("conectada" no painel) e guarda a situação
 * do som que ela contou (`sound`: valor cru do cabeçalho).
 */
export async function getScreenState(
  db: PrismaClient,
  storage: MusicStorage | null,
  token: string,
  sound: string | undefined,
  now: Date,
): Promise<ScreenStateDto> {
  if (!TOKEN_PATTERN.test(token)) throw screenNotFound();
  const screen = await db.screen
    .update({ where: { tokenHash: hashSessionToken(token) }, data: { lastSeenAt: now, soundStatus: soundStatusOf(sound) } })
    .catch((err: unknown) => {
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2025') return null;
      throw err;
    });
  if (!screen) throw screenNotFound();
  if (screen.pairedAt === null) {
    if (!screen.pairingExpiresAt || screen.pairingExpiresAt <= now) throw screenNotFound();
    return { status: 'PENDING', code: screen.pairingCode!, expiresAt: screen.pairingExpiresAt.toISOString() };
  }
  // Categoria sem evento (o evento foi apagado) não vale: a TV fica "sem evento".
  const state = { status: 'PAIRED' as const, name: screen.name!, eventId: screen.eventId, categoryId: screen.eventId ? screen.categoryId : null };
  if (!screen.musicEnabled || !screen.eventId || !storage) return state;
  const tracks = (await readyTracks(db, storage)).map(({ id, url }) => ({ id, url }));
  return { ...state, music: { volume: screen.musicVolume, tracks } };
}

/** Evento público com a categoria (se houver); senão erro no campo. */
async function checkTarget(db: Prisma.TransactionClient, eventId: string, categoryId: string | null): Promise<void> {
  const event = await db.event.findUnique({ where: { id: eventId }, select: { status: true } });
  if (!event) throw fieldError('eventId', 'Evento não encontrado.');
  if (!(SHOWABLE as readonly string[]).includes(event.status)) {
    throw fieldError('eventId', 'Publique o evento antes de mostrá-lo no telão.');
  }
  if (categoryId === null) return;
  const inEvent = await db.eventCategory.findUnique({ where: { eventId_categoryId: { eventId, categoryId } }, select: { id: true } });
  if (!inEvent) throw fieldError('categoryId', 'Esta categoria não está no evento.');
}

const screenSelect = {
  id: true,
  name: true,
  eventId: true,
  categoryId: true,
  lastSeenAt: true,
  musicEnabled: true,
  musicVolume: true,
  soundStatus: true,
  event: { select: { name: true } },
  category: { select: { name: true } },
} satisfies Prisma.ScreenSelect;

function toDto(s: Prisma.ScreenGetPayload<{ select: typeof screenSelect }>, now: Date): ScreenDto {
  const hasEvent = s.eventId !== null;
  return {
    id: s.id,
    name: s.name ?? '',
    eventId: s.eventId,
    eventName: s.event?.name ?? null,
    categoryId: hasEvent ? s.categoryId : null,
    categoryName: hasEvent ? (s.category?.name ?? null) : null,
    online: now.getTime() - s.lastSeenAt.getTime() <= SCREEN_ONLINE_WINDOW_MS,
    lastSeenAt: s.lastSeenAt.toISOString(),
    musicEnabled: s.musicEnabled,
    musicVolume: s.musicVolume,
    soundStatus: soundStatusOf(s.soundStatus),
  };
}

/** Auditoria guarda o que a TV mostra (nome, evento, categoria), nunca o token. */
const auditView = (s: { name: string | null; eventId: string | null; categoryId: string | null }) => ({
  name: s.name,
  eventId: s.eventId,
  categoryId: s.categoryId,
});

/** TVs conectadas, em ordem de nome, e quantas músicas há para tocar. */
export async function listScreens(db: PrismaClient, storage: MusicStorage | null, now: Date): Promise<ScreenListDto> {
  const screens = await db.screen.findMany({ where: { pairedAt: { not: null } }, select: screenSelect, orderBy: [{ name: 'asc' }, { id: 'asc' }] });
  const musicTrackCount = storage ? await db.musicTrack.count({ where: { status: 'READY' } }) : 0;
  return { screens: screens.map((s) => toDto(s, now)), musicTrackCount };
}

/** Conecta a TV que mostra o código. Código errado ou vencido: erro no campo, sem dizer qual dos dois. */
export async function pairScreen(db: PrismaClient, body: unknown, userId: string, now: Date): Promise<ScreenDto> {
  const input = pairScreenSchema.parse(body ?? {});
  return db.$transaction(async (tx) => {
    const pending = await tx.screen.findUnique({ where: { pairingCode: input.code }, select: { id: true, pairedAt: true, pairingExpiresAt: true } });
    if (!pending || pending.pairedAt !== null || !pending.pairingExpiresAt || pending.pairingExpiresAt <= now) {
      throw fieldError('code', 'Código não encontrado ou vencido. Confira os números na TV.');
    }
    await checkTarget(tx, input.eventId, input.categoryId);
    // Update condicional: duas pessoas digitando o mesmo código ao mesmo tempo, só uma conecta.
    const { count } = await tx.screen.updateMany({
      where: { id: pending.id, pairedAt: null },
      data: { pairedAt: now, pairingCode: null, pairingExpiresAt: null, name: input.name, eventId: input.eventId, categoryId: input.categoryId },
    });
    if (count === 0) throw fieldError('code', 'Código não encontrado ou vencido. Confira os números na TV.');
    const after = { name: input.name, eventId: input.eventId, categoryId: input.categoryId };
    await tx.auditLog.create({ data: { entityType: 'screen', entityId: pending.id, action: 'screen.pair', after, userId } });
    return toDto(await tx.screen.findUniqueOrThrow({ where: { id: pending.id }, select: screenSelect }), now);
  });
}

/** Troca nome, evento ou categoria de uma TV conectada. A TV percebe na próxima pergunta (até 10 s). */
export async function updateScreen(db: PrismaClient, id: string, body: unknown, userId: string, now: Date): Promise<ScreenDto> {
  const input = updateScreenSchema.parse(body ?? {});
  return db.$transaction(async (tx) => {
    const before = await tx.screen.findFirst({ where: { id, pairedAt: { not: null } }, select: { name: true, eventId: true, categoryId: true } });
    if (!before) throw new AppError(404, 'SCREEN_NOT_FOUND', 'TV não encontrada.');
    await checkTarget(tx, input.eventId, input.categoryId);
    const updated = await tx.screen.update({
      where: { id },
      data: { name: input.name, eventId: input.eventId, categoryId: input.categoryId },
      select: screenSelect,
    });
    const after = auditView(updated);
    if (JSON.stringify(auditView(before)) !== JSON.stringify(after)) {
      await tx.auditLog.create({ data: { entityType: 'screen', entityId: id, action: 'screen.update', before: auditView(before), after, userId } });
    }
    return toDto(updated, now);
  });
}

/** Liga, desliga ou muda o volume da música de uma TV. Ela obedece na próxima pergunta (até 10 s). */
export async function updateScreenSound(db: PrismaClient, id: string, body: unknown, userId: string, now: Date): Promise<ScreenDto> {
  const after = updateScreenSoundSchema.parse(body ?? {});
  return db.$transaction(async (tx) => {
    const before = await tx.screen.findFirst({ where: { id, pairedAt: { not: null } }, select: { musicEnabled: true, musicVolume: true } });
    if (!before) throw new AppError(404, 'SCREEN_NOT_FOUND', 'TV não encontrada.');
    if (before.musicEnabled !== after.musicEnabled || before.musicVolume !== after.musicVolume) {
      await tx.screen.update({ where: { id }, data: after });
      await tx.auditLog.create({ data: { entityType: 'screen', entityId: id, action: 'screen.sound', before, after, userId } });
    }
    return toDto(await tx.screen.findUniqueOrThrow({ where: { id }, select: screenSelect }), now);
  });
}

/** Desconecta: apaga a TV. Ela recebe 404 na próxima pergunta e volta a mostrar um código novo. */
export async function unpairScreen(db: PrismaClient, id: string, userId: string): Promise<void> {
  await db.$transaction(async (tx) => {
    const before = await tx.screen.findFirst({ where: { id, pairedAt: { not: null } }, select: { name: true, eventId: true, categoryId: true } });
    if (!before) throw new AppError(404, 'SCREEN_NOT_FOUND', 'TV não encontrada.');
    await tx.screen.delete({ where: { id } });
    await tx.auditLog.create({ data: { entityType: 'screen', entityId: id, action: 'screen.unpair', before: auditView(before), userId } });
  });
}
