import type { Prisma, PrismaClient } from '@mxpro/db';
import { raceConfigSchema } from '@mxpro/rules-engine';
import type { HeatPackDto, TimekeepingHeatDto } from '@mxpro/shared';
import { AppError } from '../errors.ts';

/**
 * Baterias para a cronometragem e o "pacote offline" que o tablet baixa antes de ir para a pista
 * (spec §5.3 e §5.5). O pacote não leva dado pessoal: só nº, nome e categoria do piloto.
 */

const heatInclude = {
  event: { select: { name: true, timeZone: true } },
  categories: { select: { eventCategoryId: true, eventCategory: { select: { category: { select: { name: true } } } } } },
} satisfies Prisma.HeatInclude;
type HeatRow = Prisma.HeatGetPayload<{ include: typeof heatInclude }>;

/** Data civil (AAAA-MM-DD) de um instante no fuso do evento. "en-CA" já formata assim. */
function dateInZone(instant: Date, timeZone: string): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(instant);
}

function toDto(heat: HeatRow): TimekeepingHeatDto {
  return {
    id: heat.id,
    name: heat.name,
    eventId: heat.eventId,
    eventName: heat.event.name,
    scheduledAt: heat.scheduledAt?.toISOString() ?? null,
    status: heat.status,
    categoryNames: heat.categories.map((c) => c.eventCategory.category.name).sort((a, b) => a.localeCompare(b, 'pt-BR')),
    gridReady: heat.gridGeneratedAt !== null,
  };
}

/** Baterias de eventos publicados que ainda não acabaram (hoje, no fuso do evento, conta), por horário. */
export async function listTimekeepingHeats(db: PrismaClient, now: Date): Promise<TimekeepingHeatDto[]> {
  // Filtro grosso no banco (folga de 2 dias cobre qualquer fuso); o corte exato é por evento, abaixo.
  const roughFloor = new Date(now.getTime() - 2 * 86_400_000);
  const heats = await db.heat.findMany({
    where: { status: { not: 'CANCELED' }, event: { status: 'PUBLISHED', endDate: { gte: roughFloor } } },
    include: heatInclude,
    orderBy: [{ scheduledAt: { sort: 'asc', nulls: 'last' } }, { createdAt: 'asc' }],
  });
  const endDates = new Map<string, string>();
  const events = await db.event.findMany({ where: { id: { in: [...new Set(heats.map((h) => h.eventId))] } }, select: { id: true, endDate: true } });
  for (const e of events) endDates.set(e.id, e.endDate.toISOString().slice(0, 10));
  return heats.filter((h) => endDates.get(h.eventId)! >= dateInZone(now, h.event.timeZone)).map(toDto);
}

/** Tudo que o tablet precisa para operar a bateria sem internet. */
export async function getHeatPack(db: PrismaClient, heatId: string, now: Date): Promise<HeatPackDto> {
  const heat = await db.heat.findUnique({ where: { id: heatId }, include: heatInclude });
  if (!heat) throw new AppError(404, 'HEAT_NOT_FOUND', 'Bateria não encontrada.');
  // O grid é opcional (não há hora certa de largar; o organizador decide). Com grid, os pilotos vêm na ordem dele;
  // confirmado fora do grid (pagou depois de gerar) ou bateria sem grid: pela ordem do nº de largada.
  const registrationSelect = {
    id: true,
    raceNumber: true,
    eventCategoryId: true,
    pilot: { select: { name: true } },
    eventCategory: { select: { categoryId: true } },
  } satisfies Prisma.RegistrationSelect;
  const [positions, confirmed] = await Promise.all([
    db.gridPosition.findMany({
      where: { heatId, registration: { status: 'CONFIRMED' } },
      orderBy: { position: 'asc' },
      select: { registration: { select: registrationSelect } },
    }),
    db.registration.findMany({
      where: { status: 'CONFIRMED', eventCategoryId: { in: heat.categories.map((c) => c.eventCategoryId) } },
      select: registrationSelect,
    }),
  ]);
  const inGrid = new Set(positions.map((p) => p.registration.id));
  const outside = confirmed
    .filter((r) => !inGrid.has(r.id))
    .sort((a, b) => a.raceNumber.localeCompare(b.raceNumber, 'pt-BR', { numeric: true }) || a.pilot.name.localeCompare(b.pilot.name, 'pt-BR'));
  const registrations = [...positions.map((p) => p.registration), ...outside];

  const categories = [];
  for (const hc of heat.categories) {
    // Versão vigente = a de maior número.
    const latest = await db.raceConfigVersion.findFirst({ where: { eventCategoryId: hc.eventCategoryId }, orderBy: { version: 'desc' } });
    if (!latest) throw new AppError(409, 'RULES_PENDING', 'As regras desta categoria ainda não foram salvas.');
    // Passa pelo motor de novo: o tablet nunca recebe configuração inválida.
    const config = raceConfigSchema.parse(latest.config);
    // A cronometragem por voltas é só do motocross; outra modalidade (Enduro) não entra no pacote.
    if (config.modality !== 'MOTOCROSS') continue;
    categories.push({
      eventCategoryId: hc.eventCategoryId,
      name: hc.eventCategory.category.name,
      configVersionId: latest.id,
      config,
    });
  }

  return {
    heat: { ...toDto(heat), timeZone: heat.event.timeZone },
    entries: registrations.map((r) => ({
      registrationId: r.id,
      raceNumber: r.raceNumber,
      pilotName: r.pilot.name,
      categoryId: r.eventCategory.categoryId,
      eventCategoryId: r.eventCategoryId,
    })),
    categories,
    serverNow: now.getTime(),
  };
}
