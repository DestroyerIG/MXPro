import { createHash } from 'node:crypto';
import type { PrismaClient } from '@mxpro/db';
import {
  EVENT_LOGO_ERROR_MESSAGE,
  EVENT_LOGO_MAX_BYTES,
  type EventLogoType,
  uploadEventLogoSchema,
} from '@mxpro/shared';
import { AppError } from '../errors.ts';
import { existingEvent } from './event-guard.ts';

/**
 * Logo do evento guardada no Postgres (ADR 0012). Os bytes ficam numa tabela à parte (`event_logos`) para as listas
 * de eventos não carregarem imagem. O tipo é conferido pelos bytes mágicos: o `contentType` declarado não vale nada
 * sozinho (um .png que na verdade é SVG/HTML é recusado).
 */

const invalidLogo = () => new AppError(400, 'INVALID_LOGO', EVENT_LOGO_ERROR_MESSAGE);

/** Tamanho máximo do texto base64 que pode decodificar para até 1 MB (recusa antes de alocar o buffer). */
const MAX_BASE64_LENGTH = Math.ceil(EVENT_LOGO_MAX_BYTES / 3) * 4;
const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/;

/** Tipo real da imagem pelos primeiros bytes; `null` se não for PNG, JPEG nem WebP. */
export function detectImageType(bytes: Uint8Array): EventLogoType | null {
  const startsWith = (sig: number[], offset = 0) => sig.every((b, i) => bytes[offset + i] === b);
  if (startsWith([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return 'image/png';
  if (startsWith([0xff, 0xd8, 0xff])) return 'image/jpeg';
  // WebP: "RIFF" + tamanho (4 bytes) + "WEBP"
  if (startsWith([0x52, 0x49, 0x46, 0x46]) && startsWith([0x57, 0x45, 0x42, 0x50], 8)) return 'image/webp';
  return null;
}

/** Corpo do PUT → bytes validados (formato, base64, tamanho e tipo real). Qualquer falha é `400 INVALID_LOGO`. */
export function parseLogoUpload(body: unknown): { contentType: EventLogoType; data: Uint8Array<ArrayBuffer> } {
  const parsed = uploadEventLogoSchema.safeParse(body);
  if (!parsed.success) throw invalidLogo();
  const { contentType, dataBase64 } = parsed.data;
  if (dataBase64.length > MAX_BASE64_LENGTH || dataBase64.length % 4 !== 0 || !BASE64.test(dataBase64)) throw invalidLogo();
  // Cópia em Uint8Array: é o tipo que o Prisma aceita para `Bytes`.
  const data = Uint8Array.from(Buffer.from(dataBase64, 'base64'));
  if (data.length === 0 || data.length > EVENT_LOGO_MAX_BYTES) throw invalidLogo();
  if (detectImageType(data) !== contentType) throw invalidLogo();
  return { contentType, data };
}

/** `logoVersion` dos DTOs: 16 primeiros caracteres hex do sha256 (null sem logo). */
export const logoVersionOf = (logo: { sha256: string } | null | undefined): string | null => logo?.sha256.slice(0, 16) ?? null;

export async function saveEventLogo(db: PrismaClient, eventId: string, body: unknown, userId: string): Promise<{ logoVersion: string }> {
  await existingEvent(db, eventId);
  const { contentType, data } = parseLogoUpload(body);
  const sha256 = createHash('sha256').update(data).digest('hex');
  const fields = { contentType, data, sizeBytes: data.length, sha256, updatedById: userId, updatedAt: new Date() };
  await db.$transaction(async (tx) => {
    const before = await tx.eventLogo.findUnique({ where: { eventId }, select: { contentType: true, sizeBytes: true, sha256: true } });
    await tx.eventLogo.upsert({ where: { eventId }, create: { eventId, ...fields }, update: fields });
    // A auditoria guarda só tipo, tamanho e hash — nunca os bytes.
    await tx.auditLog.create({
      data: {
        entityType: 'event',
        entityId: eventId,
        action: 'event.logo.update',
        before: before ?? undefined,
        after: { contentType, sizeBytes: data.length, sha256 },
        userId,
      },
    });
  });
  return { logoVersion: sha256.slice(0, 16) };
}

/** Remove a logo (idempotente: sem logo não é erro e não gera auditoria). */
export async function removeEventLogo(db: PrismaClient, eventId: string, userId: string): Promise<void> {
  await existingEvent(db, eventId);
  await db.$transaction(async (tx) => {
    const before = await tx.eventLogo.findUnique({ where: { eventId }, select: { contentType: true, sizeBytes: true, sha256: true } });
    if (!before) return;
    await tx.eventLogo.delete({ where: { eventId } });
    await tx.auditLog.create({
      data: { entityType: 'event', entityId: eventId, action: 'event.logo.remove', before, userId },
    });
  });
}

export interface EventLogoFile {
  contentType: string;
  data: Buffer;
  sha256: string;
}

/**
 * Bytes da logo. `publicOnly`: só evento PUBLICADO (rascunho, encerrado e cancelado respondem 404 igual a
 * "não existe", para não vazar a existência do evento).
 */
export async function readEventLogo(db: PrismaClient, eventId: string, opts: { publicOnly: boolean }): Promise<EventLogoFile> {
  const logo = await db.eventLogo.findFirst({
    where: { eventId, ...(opts.publicOnly ? { event: { status: 'PUBLISHED' } } : {}) },
    select: { contentType: true, data: true, sha256: true },
  });
  if (!logo) throw new AppError(404, 'LOGO_NOT_FOUND', 'Este evento não tem logo.');
  return { contentType: logo.contentType, data: Buffer.from(logo.data), sha256: logo.sha256 };
}
