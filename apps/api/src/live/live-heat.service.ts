import { SETTINGS_ID } from '@mxpro/db';
import type { PrismaClient } from '@mxpro/db';
import {
  type HeatResult,
  type HeatRow,
  type RaceConfig,
  type TimingEventInput,
  computeHeatResult,
  heatStart,
  raceConfigSchema,
} from '@mxpro/rules-engine';
import { deriveHeatStatus } from '../timing/heat-status.ts';
import { type LiveCategoryDto, type LiveHeatDto, type LiveHeatStatus, type LiveRowDto, eventDayKey, publicDisplayName } from '@mxpro/shared';

/**
 * Classificação ao vivo de UMA bateria (spec §5.1 e §5.2). Só lê: o resultado é sempre derivado dos
 * `timing_events` pelo motor de regras (nada é recalculado aqui) e o DTO só carrega nº, nome de
 * exibição e equipe, nunca dado pessoal.
 */

/** Só o que precisamos do logger do Fastify/pino; os testes e chamadores sem log usam o padrão mudo. */
export interface LiveLogger {
  warn(obj: object, msg: string): void;
  error(obj: object, msg: string): void;
}
const silentLogger: LiveLogger = { warn: () => undefined, error: () => undefined };

/** Garante a lista de eventos no formato do motor (mesma conversão do status da bateria). */
function toEngineEvents(
  rows: { id: string; type: TimingEventInput['type']; registrationId: string | null; deviceTimestamp: Date; payload: unknown }[],
): TimingEventInput[] {
  return rows.map((r) => ({
    id: r.id,
    type: r.type,
    registrationId: r.registrationId,
    deviceTimestamp: r.deviceTimestamp.getTime(),
    payload: (r.payload ?? {}) as TimingEventInput['payload'],
  }));
}

function toRow(row: HeatRow, names: Map<string, { displayName: string; raceNumber: string; team: string | null }>): LiveRowDto {
  const who = names.get(row.registrationId)!;
  return {
    position: row.position,
    raceNumber: who.raceNumber,
    displayName: who.displayName,
    team: who.team,
    laps: row.laps,
    bestLapMs: row.bestLapMs,
    lastLapMs: row.lapTimesMs.at(-1) ?? null,
    // O motor já entrega o gap no formato público (LEADER | TIME | LAPS): só repassamos.
    gap: row.gap,
    status: row.status,
    penaltyMs: row.penaltyMs,
  };
}

/** A bandeirada da bateria é a mais cedo entre as categorias (ordem das linhas no banco não pode mudar o resultado). */
function earliestFlagAt(results: { flagAt: number | null }[]): number | null {
  const all = results.flatMap((r) => (r.flagAt === null ? [] : [r.flagAt]));
  return all.length ? Math.min(...all) : null;
}

/** Uma categoria da bateria já resolvida: config (congelada na largada) e resultado do motor. */
export interface ResolvedCategory {
  eventCategoryId: string;
  categoryId: string;
  categoryName: string;
  /** Inscritos do grid nesta categoria. */
  own: { id: string; raceNumber: string; team: string | null; eventCategoryId: string }[];
  /** null = sem versão de regras ou config inválida (a categoria fica `unavailable`). */
  config: RaceConfig | null;
  /** null quando não há largada, não há inscritos ou a config está indisponível. */
  result: HeatResult | null;
}

export interface ResolvedHeat {
  heat: { id: string; eventId: string; name: string; scheduledAt: Date | null; timeZone: string };
  status: LiveHeatStatus;
  /** Instante da largada efetiva (ms), ou null se ainda não largou. */
  startedAt: number | null;
  people: Map<string, { displayName: string; raceNumber: string; team: string | null; eventCategoryId: string }>;
  categories: ResolvedCategory[];
}

/**
 * Parte comum ao ao vivo da bateria e ao geral do dia (spec §5.1): carrega a bateria, escolhe a config de
 * cada categoria (a citada na largada; senão a mais alta) e chama o motor UMA vez por categoria, porque ele
 * recebe uma config por chamada. Devolve null para bateria inexistente, cancelada ou de evento não público.
 */
export async function resolveHeat(db: PrismaClient, heatId: string, log: LiveLogger = silentLogger): Promise<ResolvedHeat | null> {
  const heat = await db.heat.findUnique({
    where: { id: heatId },
    include: {
      event: { select: { status: true, timeZone: true } },
      categories: { select: { eventCategoryId: true, eventCategory: { select: { category: { select: { id: true, name: true } } } } } },
    },
  });
  if (!heat || heat.status === 'CANCELED') return null;
  if (heat.event.status !== 'PUBLISHED' && heat.event.status !== 'FINISHED') return null;

  const [settings, grid, eventRows] = await Promise.all([
    db.settings.findUnique({ where: { id: SETTINGS_ID }, select: { publicNameDisplay: true } }),
    db.gridPosition.findMany({
      where: { heatId },
      orderBy: { position: 'asc' },
      select: { registration: { select: { id: true, raceNumber: true, team: true, eventCategoryId: true, pilot: { select: { name: true } } } } },
    }),
    db.timingEvent.findMany({ where: { heatId }, select: { id: true, type: true, registrationId: true, deviceTimestamp: true, payload: true } }),
  ]);
  const nameMode = settings?.publicNameDisplay ?? 'FULL_NAME';
  const events = toEngineEvents(eventRows);
  // Status derivado dos lançamentos (mesma função da ingestão): não depende de a coluna já ter sido atualizada.
  const status = deriveHeatStatus(heat.status, events) as LiveHeatStatus;
  const start = heatStart(events);
  const startEvent = start ? events.find((e) => e.id === start.startEventId) : undefined;
  const citedIds = startEvent?.payload?.configVersionIds ?? [];

  const people = new Map(
    grid.map(({ registration: r }) => [
      r.id,
      { displayName: publicDisplayName(r.pilot.name, nameMode), raceNumber: r.raceNumber, team: r.team, eventCategoryId: r.eventCategoryId },
    ]),
  );

  // Versões das regras: a citada na largada (congelada) ou, na falta dela, a de maior número.
  const versions = await db.raceConfigVersion.findMany({
    where: { eventCategoryId: { in: heat.categories.map((c) => c.eventCategoryId) } },
    orderBy: { version: 'desc' },
    select: { id: true, eventCategoryId: true, config: true },
  });

  const categories: ResolvedCategory[] = heat.categories.map((hc) => {
    const catalog = hc.eventCategory.category;
    const own = grid.map((g) => g.registration).filter((r) => r.eventCategoryId === hc.eventCategoryId);
    const mine = versions.filter((v) => v.eventCategoryId === hc.eventCategoryId);
    const cited = mine.find((v) => citedIds.includes(v.id));
    const chosen = cited ?? mine[0];
    // Sem largada ainda não há config congelada: usar a mais alta é o normal (sem aviso a cada consulta).
    if (start && !cited) log.warn({ heatId, eventCategoryId: hc.eventCategoryId, configFallback: true }, 'ao vivo: usando a versão mais recente das regras');

    let config: RaceConfig | null = null;
    if (chosen) {
      const parsed = raceConfigSchema.safeParse(chosen.config);
      if (parsed.success) config = parsed.data;
      else log.error({ heatId, eventCategoryId: hc.eventCategoryId, configVersionId: chosen.id }, 'ao vivo: configuração inválida');
    }
    // O motor recebe UMA config por chamada; por isso uma chamada por categoria (cada uma com a sua).
    const result =
      config && start && own.length > 0
        ? computeHeatResult({
            config,
            startedAt: start.startedAt,
            entries: own.map((r) => ({ registrationId: r.id, categoryId: hc.eventCategoryId })),
            events,
          })
        : null;
    return { eventCategoryId: hc.eventCategoryId, categoryId: catalog.id, categoryName: catalog.name, own, config, result };
  });

  return {
    heat: { id: heat.id, eventId: heat.eventId, name: heat.name, scheduledAt: heat.scheduledAt, timeZone: heat.event.timeZone },
    status,
    startedAt: start?.startedAt ?? null,
    people,
    categories,
  };
}

export async function computeLiveHeat(
  db: PrismaClient,
  heatId: string,
  version: number,
  now: Date,
  log: LiveLogger = silentLogger,
): Promise<LiveHeatDto | null> {
  const resolved = await resolveHeat(db, heatId, log);
  if (!resolved) return null;
  const { heat, status, startedAt, people } = resolved;

  const categories: LiveCategoryDto[] = [];
  const results: { finished: boolean; flagAt: number | null }[] = [];

  for (const rc of resolved.categories) {
    const base = { categoryId: rc.categoryId, categoryName: rc.categoryName };
    const { config } = rc;
    if (!config) {
      categories.push({ ...base, leaderLaps: 0, totalLaps: null, rows: [], unavailable: true });
      continue;
    }
    const totalLaps = config.finish.type === 'FIXED_LAPS' ? config.finish.laps : null;

    if (startedAt === null) {
      // Aguardando largada: a ordem do grid, sem tempos.
      const rows: LiveRowDto[] = rc.own.map((r) => ({
        position: null,
        raceNumber: r.raceNumber,
        displayName: people.get(r.id)!.displayName,
        team: r.team,
        laps: 0,
        bestLapMs: null,
        lastLapMs: null,
        gap: null,
        status: 'DNS',
        penaltyMs: 0,
      }));
      categories.push({ ...base, leaderLaps: 0, totalLaps, rows, unavailable: false });
      continue;
    }

    if (!rc.result) {
      categories.push({ ...base, leaderLaps: 0, totalLaps, rows: [], unavailable: false });
      continue;
    }

    const { result } = rc;
    results.push({ finished: result.finished, flagAt: result.flagAt });
    const rows = (result.categories[0]?.rows ?? []).map((r) => toRow(r, people));
    const leaderLaps = (result.categories[0]?.rows ?? []).find((r) => r.position === 1)?.laps ?? 0;
    categories.push({ ...base, leaderLaps, totalLaps, rows, unavailable: false });
  }

  categories.sort((a, b) => a.categoryName.localeCompare(b.categoryName, 'pt-BR'));

  const dayBase = startedAt ?? heat.scheduledAt?.getTime() ?? null;
  return {
    heat: {
      id: heat.id,
      eventId: heat.eventId,
      name: heat.name,
      status,
      scheduledAt: heat.scheduledAt?.getTime() ?? null,
      startedAt,
      finished: results.length > 0 && results.every((r) => r.finished),
      flagAt: earliestFlagAt(results),
      day: dayBase === null ? null : eventDayKey(dayBase, heat.timeZone),
    },
    categories,
    updatedAt: now.getTime(),
    version,
  };
}
