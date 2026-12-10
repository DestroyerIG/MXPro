import { Prisma, type PrismaClient } from '@mxpro/db';
import { CONSENT_DOCUMENT_VERSION, type PilotSearchItemDto, type StaffRegistrationDto, createManualRegistrationSchema } from '@mxpro/shared';
import { AppError } from '../errors.ts';
import { editableEvent, fieldError } from '../events/event-guard.ts';
import { checkSlots, lockCategory, mapUniqueError } from './registrations.service.ts';
import { findInEvent, toStaffDto } from './staff-registrations.service.ts';

/**
 * Inscrição manual (secretaria): o piloto pagou ou assinou em papel, sem Pix. A inscrição já nasce
 * CONFIRMED (origem MANUAL), o aceite fica registrado como PAPER com quem cadastrou, e a criação
 * vai para a auditoria. Conta, inscrição, aceites e auditoria saem juntos, sob a trava da categoria.
 */

const pilotEmailExists = (pilotId: string) =>
  new AppError(409, 'PILOT_EMAIL_EXISTS', 'Já existe um piloto com este e-mail. Use o piloto já cadastrado.', { pilotId });

export async function createManualRegistration(
  db: PrismaClient,
  eventId: string,
  body: unknown,
  userId: string,
  now: Date,
): Promise<StaffRegistrationDto> {
  const input = createManualRegistrationSchema.parse(body);
  await editableEvent(db, eventId);

  const ec = await db.eventCategory.findFirst({ where: { id: input.eventCategoryId, eventId }, select: { id: true, maxEntries: true } });
  if (!ec) throw fieldError('eventCategoryId', 'Categoria não encontrada neste evento.');

  const pilot = input.pilot;
  if ('existingPilotId' in pilot) {
    const found = await db.user.findFirst({ where: { id: pilot.existingPilotId, role: 'PILOT' }, select: { id: true } });
    if (!found) throw fieldError('pilot.existingPilotId', 'Piloto não encontrado.');
  } else if (pilot.email) {
    const owner = await db.user.findUnique({ where: { email: pilot.email }, select: { id: true } });
    if (owner) throw pilotEmailExists(owner.id);
  }

  let registrationId: string;
  try {
    registrationId = await db.$transaction(async (tx) => {
      await lockCategory(tx, ec.id);
      await checkSlots(tx, ec, { raceNumber: input.raceNumber, pilotId: null }, now);

      let pilotId: string;
      if ('existingPilotId' in pilot) {
        pilotId = pilot.existingPilotId;
        const dup = await tx.registration.count({
          where: { eventCategoryId: ec.id, pilotId, OR: [{ status: 'CONFIRMED' }, { status: 'PENDING_PAYMENT', holdExpiresAt: { gt: now } }] },
        });
        if (dup > 0) throw new AppError(409, 'ALREADY_REGISTERED', 'Este piloto já tem inscrição nesta categoria.');
        // WhatsApp informado no balcão atualiza o cadastro; em branco, fica o que o piloto já tinha.
        if (input.whatsapp) await tx.user.update({ where: { id: pilotId }, data: { whatsapp: input.whatsapp } });
      } else {
        const user = await tx.user.create({
          data: { name: pilot.name, email: pilot.email ?? null, passwordHash: null, role: 'PILOT', whatsapp: input.whatsapp },
          select: { id: true },
        });
        pilotId = user.id;
        await tx.consent.create({
          data: { userId: pilotId, kind: 'PRIVACY_POLICY', documentVersion: CONSENT_DOCUMENT_VERSION, method: 'PAPER', recordedById: userId, acceptedAt: now },
        });
      }

      const registration = await tx.registration.create({
        data: {
          eventId,
          eventCategoryId: ec.id,
          pilotId,
          raceNumber: input.raceNumber,
          bike: input.bike,
          team: input.team,
          // Sem cobrança online: não entra como receita do Pix (não há Payment).
          entryFeeCents: 0,
          status: 'CONFIRMED',
          confirmedAt: now,
          source: 'MANUAL',
        },
      });
      await tx.consent.create({
        data: {
          userId: pilotId,
          registrationId: registration.id,
          kind: 'LIABILITY_WAIVER',
          documentVersion: CONSENT_DOCUMENT_VERSION,
          method: 'PAPER',
          recordedById: userId,
          acceptedAt: now,
        },
      });
      await tx.auditLog.create({
        data: {
          entityType: 'registration',
          entityId: registration.id,
          action: 'registration.manual_create',
          after: { pilotId, newPilot: !('existingPilotId' in pilot), raceNumber: input.raceNumber, eventCategoryId: ec.id },
          userId,
          createdAt: now,
        },
      });
      return registration.id;
    });
  } catch (err) {
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002' && JSON.stringify(err.meta ?? {}).includes('email') && 'email' in pilot && pilot.email) {
      // Corrida: outro cadastro com o mesmo e-mail entrou entre a checagem e a criação.
      const owner = await db.user.findUnique({ where: { email: pilot.email }, select: { id: true } });
      if (owner) throw pilotEmailExists(owner.id);
    }
    if (err instanceof AppError) throw err;
    mapUniqueError(err);
  }
  return toStaffDto(await findInEvent(db, eventId, registrationId));
}


// ─── Busca de pilotos ──────────────────────────────────────────────────────────────────────

const ACCENTED = 'áàâãäéèêëíìîïóòôõöúùûüçñ';
const PLAIN = 'aaaaaeeeeiiiiooooouuuucn';
const strip = (v: string) => v.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();

/** `r***@gmail.com`: a equipe confere se é a pessoa certa sem ver o e-mail inteiro. */
export function maskEmail(email: string | null): string | null {
  if (!email) return null;
  const at = email.indexOf('@');
  if (at < 1) return null;
  return `${email[0]}***${email.slice(at)}`;
}

/**
 * Pilotos (só PILOT) cujo nome contém o texto, sem diferenciar maiúsculas nem acentos. Usamos
 * `translate()` do Postgres em vez da extensão `unaccent` (não criamos extensão só para isto).
 */
export async function searchPilots(db: PrismaClient, rawSearch: unknown): Promise<PilotSearchItemDto[]> {
  const search = typeof rawSearch === 'string' ? rawSearch.trim() : '';
  if (search.length < 2) throw fieldError('search', 'Digite ao menos 2 letras para buscar.');
  const pattern = `%${strip(search).replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
  const ids = await db.$queryRaw<{ id: string }[]>(Prisma.sql`
    SELECT id FROM users
    WHERE role = 'PILOT' AND translate(lower(name), ${ACCENTED}, ${PLAIN}) LIKE ${pattern}
    ORDER BY name ASC LIMIT 20`);
  if (ids.length === 0) return [];
  const users = await db.user.findMany({
    where: { id: { in: ids.map((r) => r.id) } },
    select: { id: true, name: true, email: true, registrations: { orderBy: { createdAt: 'desc' }, take: 1, select: { raceNumber: true } } },
  });
  const order = new Map(ids.map((r, i) => [r.id, i]));
  return users
    .sort((a, b) => order.get(a.id)! - order.get(b.id)!)
    .map((u) => ({ id: u.id, name: u.name, emailMasked: maskEmail(u.email), lastRaceNumber: u.registrations[0]?.raceNumber ?? null }));
}
