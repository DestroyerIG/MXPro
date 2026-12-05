import { randomInt } from 'node:crypto';
import type { Prisma, PrismaClient } from '@mxpro/db';
import { MOTOCROSS_TEMPLATE, type RaceConfig, START_LABELS, type StartType, buildGrid, raceConfigSchema } from '@mxpro/rules-engine';
import { type GridPilotDto, type HeatGridDto, MODALITY_LABELS, type Modality, type SessionUser } from '@mxpro/shared';
import { AppError } from '../errors.ts';
import { byName, editableEvent, existingEvent } from './event-guard.ts';

/**
 * Grid de largada da bateria (passo 6.7). Entram TODOS os inscritos pagos (confirmados) das
 * categorias da bateria; a vistoria é conferida na largada (quem não foi aprovado aparece
 * sinalizado). A ordem vem do motor de regras, pela regra de largada da categoria:
 * sorteio (com semente gravada, reproduzível) ou ordem de inscrição.
 */

/** Modelo pronto por modalidade (mesma tabela das regras da prova). */
const TEMPLATES: Partial<Record<Modality, RaceConfig>> = { MOTOCROSS: MOTOCROSS_TEMPLATE };

const heatInclude = {
  event: { select: { name: true, timeZone: true, status: true } },
  categories: {
    include: {
      eventCategory: {
        select: {
          id: true,
          modality: true,
          category: { select: { name: true } },
          raceConfigs: { orderBy: { version: 'desc' }, take: 1, select: { config: true } },
        },
      },
    },
  },
  gridGeneratedBy: { select: { id: true, name: true } },
  gridPositions: {
    orderBy: { position: 'asc' },
    include: {
      registration: {
        select: {
          id: true,
          status: true,
          raceNumber: true,
          inspectionStatus: true,
          pilot: { select: { name: true } },
          eventCategory: { select: { category: { select: { name: true } } } },
        },
      },
    },
  },
} satisfies Prisma.HeatInclude;
type HeatRow = Prisma.HeatGetPayload<{ include: typeof heatInclude }>;

/** Regra de largada da bateria: a das categorias, que precisam concordar. */
function startMethod(heat: HeatRow): { method: StartType | null; problem: string | null } {
  const methods = new Set<StartType>();
  for (const hc of heat.categories) {
    const ec = hc.eventCategory;
    const template = TEMPLATES[ec.modality];
    if (ec.modality === 'ENDURO') {
      return { method: null, problem: 'Enduro não usa bateria: gere o grid na página da categoria (Eventos › categorias › Grid de largada).' };
    }
    if (!template) {
      return { method: null, problem: `O grid de ${MODALITY_LABELS[ec.modality]} ainda não está disponível no sistema.` };
    }
    const saved = ec.raceConfigs[0]?.config;
    const config = saved ? raceConfigSchema.parse(saved) : template;
    // Só o motocross tem grid de largada; as demais modalidades (ex.: Enduro) não têm.
    if (config.modality !== 'MOTOCROSS') {
      return { method: null, problem: `O grid de ${MODALITY_LABELS[ec.modality]} ainda não está disponível no sistema.` };
    }
    methods.add(config.start);
  }
  if (methods.size === 0) return { method: null, problem: 'A bateria não tem categorias.' };
  if (methods.size > 1) {
    const names = [...methods].map((m) => START_LABELS[m].toLowerCase()).join(' e ');
    return {
      method: null,
      problem: `As categorias desta bateria têm regras de largada diferentes (${names}). Ajuste as regras da prova para usarem a mesma.`,
    };
  }
  return { method: [...methods][0]!, problem: null };
}

const pilotOf = (r: {
  id: string;
  raceNumber: string;
  inspectionStatus: GridPilotDto['inspectionStatus'];
  pilot: { name: string };
  eventCategory: { category: { name: string } };
}): GridPilotDto => ({
  registrationId: r.id,
  raceNumber: r.raceNumber,
  pilotName: r.pilot.name,
  categoryName: r.eventCategory.category.name,
  inspectionStatus: r.inspectionStatus,
});

const paidSelect = {
  id: true,
  raceNumber: true,
  inspectionStatus: true,
  confirmedAt: true,
  createdAt: true,
  pilot: { select: { name: true } },
  eventCategory: { select: { category: { select: { name: true } } } },
} satisfies Prisma.RegistrationSelect;

/** Inscritos pagos das categorias da bateria (quem entra no grid). */
function paidEntries(db: PrismaClient | Prisma.TransactionClient, heat: { categories: { eventCategoryId: string }[] }) {
  return db.registration.findMany({
    where: { eventCategoryId: { in: heat.categories.map((c) => c.eventCategoryId) }, status: 'CONFIRMED' },
    select: paidSelect,
  });
}

/** O grid bate com os pagos de agora? (mesmo conjunto de inscrições, todas ainda confirmadas) */
export function gridIsCurrent(gridRegistrationIds: readonly string[], paidIds: readonly string[]): boolean {
  if (gridRegistrationIds.length === 0 || gridRegistrationIds.length !== paidIds.length) return false;
  const paid = new Set(paidIds);
  return gridRegistrationIds.every((id) => paid.has(id));
}

async function loadHeat(db: PrismaClient, eventId: string, heatId: string): Promise<HeatRow> {
  const heat = await db.heat.findFirst({ where: { id: heatId, eventId }, include: heatInclude });
  if (!heat) throw new AppError(404, 'HEAT_NOT_FOUND', 'Bateria não encontrada neste evento.');
  return heat;
}

async function toDto(db: PrismaClient, heat: HeatRow): Promise<HeatGridDto> {
  const paid = await paidEntries(db, heat);
  const { method, problem } = startMethod(heat);
  const inGrid = new Set(heat.gridPositions.map((p) => p.registrationId));
  const generated = heat.gridMethod && heat.gridGeneratedAt;
  return {
    heat: {
      id: heat.id,
      name: heat.name,
      scheduledAt: heat.scheduledAt?.toISOString() ?? null,
      status: heat.status,
      categoryNames: heat.categories.map((c) => c.eventCategory.category.name).sort(byName((n) => n)),
    },
    eventName: heat.event.name,
    timeZone: heat.event.timeZone,
    method,
    methodProblem: problem,
    generated: generated
      ? { method: heat.gridMethod as StartType, generatedAt: heat.gridGeneratedAt!.toISOString(), generatedBy: heat.gridGeneratedBy, seed: heat.gridSeed }
      : null,
    positions: heat.gridPositions.map((p) => ({
      position: p.position,
      ...pilotOf(p.registration),
      active: p.registration.status === 'CONFIRMED',
    })),
    missing: paid.filter((r) => !inGrid.has(r.id)).map(pilotOf).sort((a, b) => Number(a.raceNumber) - Number(b.raceNumber)),
    stale: Boolean(generated) && !gridIsCurrent([...inGrid], paid.map((r) => r.id)),
    paidCount: paid.length,
    canGenerate: heat.status === 'SCHEDULED' && heat.event.status !== 'CANCELED' && heat.event.status !== 'FINISHED',
  };
}

export async function getHeatGrid(db: PrismaClient, eventId: string, heatId: string): Promise<HeatGridDto> {
  await existingEvent(db, eventId);
  return toDto(db, await loadHeat(db, eventId, heatId));
}

/**
 * Gera (ou gera de novo) o grid. Substitui as posições anteriores; só antes da largada.
 * `seed` só é passado pelos testes: em uso normal, a semente vem de um gerador seguro.
 */
export async function generateHeatGrid(
  db: PrismaClient,
  eventId: string,
  heatId: string,
  user: SessionUser,
  now: Date,
  seed: number = randomInt(0, 2 ** 31),
): Promise<HeatGridDto> {
  await editableEvent(db, eventId);
  const heat = await loadHeat(db, eventId, heatId);
  if (heat.status !== 'SCHEDULED') throw new AppError(409, 'HEAT_STARTED', 'Esta bateria já largou: o grid não muda mais.');
  const { method, problem } = startMethod(heat);
  if (!method) throw new AppError(409, 'GRID_RULES_CONFLICT', problem ?? 'Não foi possível definir a regra de largada.');

  await db.$transaction(async (tx) => {
    // Trava a bateria: dois cliques em "Gerar grid" ao mesmo tempo não misturam as posições.
    await tx.$executeRaw`SELECT 1 FROM "heats" WHERE "id" = ${heatId}::uuid FOR UPDATE`;
    // De novo, já com a trava: o 1º lote do cronometrista pode ter largado a bateria depois da checagem de cima.
    const locked = await tx.heat.findUnique({ where: { id: heatId }, select: { status: true } });
    if (locked?.status !== 'SCHEDULED') throw new AppError(409, 'HEAT_STARTED', 'Esta bateria já largou: o grid não muda mais.');
    const paid = await paidEntries(tx, heat);
    if (paid.length === 0) {
      throw new AppError(409, 'NO_PAID_ENTRIES', 'Nenhum inscrito pago nas categorias desta bateria ainda.');
    }
    const order = buildGrid(
      method,
      // Ordem de inscrição = quando a inscrição foi feita (a vaga foi reservada naquele momento).
      paid.map((r) => ({ registrationId: r.id, registeredAtMs: r.createdAt.getTime() })),
      seed,
    );
    const byId = new Map(paid.map((r) => [r.id, r]));
    const usedSeed = method === 'GRID_DRAW' ? seed : null;
    await tx.gridPosition.deleteMany({ where: { heatId } });
    await tx.gridPosition.createMany({ data: order.map((registrationId, i) => ({ heatId, registrationId, position: i + 1 })) });
    await tx.heat.update({
      where: { id: heatId },
      data: { gridMethod: method, gridSeed: usedSeed, gridGeneratedAt: now, gridGeneratedById: user.id },
    });
    await tx.auditLog.create({
      data: {
        entityType: 'heat',
        entityId: heatId,
        action: 'grid.generate',
        before: heat.gridMethod
          ? { method: heat.gridMethod, seed: heat.gridSeed, raceNumbers: heat.gridPositions.map((p) => p.registration.raceNumber) }
          : undefined,
        after: { method, seed: usedSeed, raceNumbers: order.map((id) => byId.get(id)!.raceNumber) },
        userId: user.id,
        createdAt: now,
      },
    });
  });
  return toDto(db, await loadHeat(db, eventId, heatId));
}
