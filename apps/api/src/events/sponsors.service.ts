import { createHash } from 'node:crypto';
import type { Prisma, PrismaClient } from '@mxpro/db';
import {
  type BoardSettingsDto,
  type EventSponsorDto,
  type LiveSponsorDto,
  type SponsorImageDto,
  boardSettingsSchema,
  sponsorsUpdateSchema,
} from '@mxpro/shared';
import { AppError } from '../errors.ts';
import { existingEvent, fieldError } from './event-guard.ts';
import { logoVersionOf, parseLogoUpload } from './event-logo.service.ts';

type Db = PrismaClient | Prisma.TransactionClient;

const select = { id: true, name: true, logoUrl: true, imageId: true, position: true, image: { select: { sha256: true } } } as const;

/** Patrocinadores do evento, na ordem de exibição. */
export async function listSponsors(db: Db, eventId: string): Promise<EventSponsorDto[]> {
  const rows = await db.eventSponsor.findMany({ where: { eventId }, orderBy: { position: 'asc' }, select });
  return rows.map(({ image, ...r }) => ({ ...r, imageVersion: logoVersionOf(image) }));
}

/** Endereço público da imagem enviada (relativo, como as outras rotas `/api` que o front usa). */
export const publicSponsorImageUrl = (eventId: string, imageId: string, version: string) =>
  `/api/public/live/events/${eventId}/sponsor-images/${imageId}?v=${version}`;

/** Patrocinadores para o telão e a página pública: nome e o endereço do logo (arquivo enviado ou link antigo). */
export async function publicSponsors(db: Db, eventId: string): Promise<LiveSponsorDto[]> {
  return (await listSponsors(db, eventId)).map((s) => ({
    name: s.name,
    logoUrl: s.imageId && s.imageVersion ? publicSponsorImageUrl(eventId, s.imageId, s.imageVersion) : (s.logoUrl ?? ''),
  }));
}

/** O que a auditoria guarda de cada patrocinador: nunca os bytes, só a origem do logo. */
const auditOf = (list: EventSponsorDto[]) => list.map(({ name, logoUrl, imageId, imageVersion }) => ({ name, logoUrl, imageId, imageVersion }));

/**
 * Substitui a lista inteira: a ordem do array vira `position`. Patrocinador não é evento de
 * tempo, então pode ser apagado; a troca fica registrada na auditoria (antes e depois).
 * As imagens enviadas que nenhum patrocinador usa mais saem junto.
 */
export async function replaceSponsors(db: PrismaClient, eventId: string, body: unknown, userId: string): Promise<EventSponsorDto[]> {
  await existingEvent(db, eventId);
  const { sponsors } = sponsorsUpdateSchema.parse(body);
  return db.$transaction(async (tx) => {
    // Imagem de outro evento (ou que não existe) não entra: o id vem do cliente.
    const imageIds = [...new Set(sponsors.flatMap((s) => (s.imageId ? [s.imageId] : [])))];
    const found = new Set((await tx.eventSponsorImage.findMany({ where: { eventId, id: { in: imageIds } }, select: { id: true } })).map((i) => i.id));
    sponsors.forEach((s, i) => {
      if (s.imageId && !found.has(s.imageId)) throw fieldError(`sponsors.${i}.imageId`, 'Imagem não encontrada. Envie o arquivo de novo.');
    });

    const before = await listSponsors(tx, eventId);
    await tx.eventSponsor.deleteMany({ where: { eventId } });
    await tx.eventSponsor.createMany({
      data: sponsors.map((s, position) => ({ eventId, name: s.name, logoUrl: s.logoUrl ?? null, imageId: s.imageId ?? null, position })),
    });
    await tx.eventSponsorImage.deleteMany({ where: { eventId, sponsors: { none: {} } } });
    const after = await listSponsors(tx, eventId);
    await tx.auditLog.create({
      data: { entityType: 'event', entityId: eventId, action: 'event.sponsors.update', before: auditOf(before), after: auditOf(after), userId },
    });
    return after;
  });
}

/**
 * Guarda a imagem de um patrocinador (mesmas regras da logo do evento: PNG, JPEG ou WebP até 1 MB, tipo pelos
 * bytes). Ainda não aparece em lugar nenhum: entra no telão quando a lista for salva com este `imageId`.
 * A mesma imagem enviada de novo no mesmo evento devolve a linha existente.
 */
export async function saveSponsorImage(db: PrismaClient, eventId: string, body: unknown, userId: string): Promise<SponsorImageDto> {
  await existingEvent(db, eventId);
  const { contentType, data } = parseLogoUpload(body);
  const sha256 = createHash('sha256').update(data).digest('hex');
  const image = await db.eventSponsorImage.upsert({
    where: { eventId_sha256: { eventId, sha256 } },
    create: { eventId, contentType, data, sizeBytes: data.length, sha256, createdById: userId },
    update: {},
    select: { id: true },
  });
  return { imageId: image.id, imageVersion: sha256.slice(0, 16) };
}

/** Bytes da imagem. `publicOnly`: só evento visível ao público (o mesmo do ao vivo); senão 404. */
export async function readSponsorImage(db: PrismaClient, eventId: string, imageId: string, opts: { publicOnly: boolean }) {
  const image = await db.eventSponsorImage.findFirst({
    where: { id: imageId, eventId, ...(opts.publicOnly ? { event: { status: { in: ['PUBLISHED', 'FINISHED'] } } } : {}) },
    select: { contentType: true, data: true, sha256: true },
  });
  if (!image) throw new AppError(404, 'SPONSOR_IMAGE_NOT_FOUND', 'Imagem não encontrada.');
  return { contentType: image.contentType, data: Buffer.from(image.data), sha256: image.sha256 };
}

/** Opções do telão do evento. */
export async function getBoardSettings(db: PrismaClient, eventId: string): Promise<BoardSettingsDto> {
  await existingEvent(db, eventId);
  const event = await db.event.findUniqueOrThrow({ where: { id: eventId }, select: { boardAlternatesEnduro: true } });
  return { alternatesEnduro: event.boardAlternatesEnduro };
}

/** Grava as opções do telão (com auditoria). O telão aplica na próxima releitura do evento (até 60 s). */
export async function updateBoardSettings(db: PrismaClient, eventId: string, body: unknown, userId: string): Promise<BoardSettingsDto> {
  const before = await getBoardSettings(db, eventId);
  const { alternatesEnduro } = boardSettingsSchema.parse(body);
  if (before.alternatesEnduro === alternatesEnduro) return before;
  await db.$transaction([
    db.event.update({ where: { id: eventId }, data: { boardAlternatesEnduro: alternatesEnduro } }),
    db.auditLog.create({ data: { entityType: 'event', entityId: eventId, action: 'event.board.update', before, after: { alternatesEnduro }, userId } }),
  ]);
  return { alternatesEnduro };
}
