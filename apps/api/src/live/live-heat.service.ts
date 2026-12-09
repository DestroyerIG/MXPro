import { SETTINGS_ID } from '@mxpro/db';
import type { PrismaClient } from '@mxpro/db';
import {
  type HeatResult,
  type HeatRow,
  type MotocrossConfigV1,
  type TimingEventInput,
  computeHeatResult,
  effectiveTimingEvents,
  heatStart,
  raceConfigSchema,
  resolveTimingEvents,
} from '@mxpro/rules-engine';
import { deriveHeatStatus } from '../timing/heat-status.ts';
import {
  type LiveCategoryDto,
  type LiveHeatDto,
  type LiveHeatStatus,
  type LiveRowDto,
  type AnyOfficialSnapshot,
  type PublicNameDisplay,
  type UnresolvedGroupDto,
  eventDayKey,
  isEnduroSnapshot,
  publicDisplayName,
} from '@mxpro/shared';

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

function toRow(row: HeatRow, names: Map<string, { displayName: string; raceNumber: string; team: string | null }>, withRegistrationId: boolean): LiveRowDto {
  const who = names.get(row.registrationId)!;
  return {
    ...(withRegistrationId ? { registrationId: row.registrationId } : {}),
    position: row.position,
    raceNumber: who.raceNumber,
    displayName: who.displayName,
    team: who.team,
    laps: row.laps,
    bestLapMs: row.bestLapMs,
    lastLapMs: row.lapTimesMs.at(-1) ?? null,
    totalTimeMs: row.totalTimeMs,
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
  /** Inscritos do grid nesta categoria, mais os de fora do grid que têm passagem (identificados pela pista ou por vínculo). */
  own: { id: string; raceNumber: string; team: string | null; eventCategoryId: string }[];
  /** null = sem versão de regras ou config inválida (a categoria fica `unavailable`). */
  config: MotocrossConfigV1 | null;
  /** Versão das regras usada (a citada na largada ou a mais alta); vai para o snapshot oficial. */
  configVersionId: string | null;
  /** null quando não há largada, não há inscritos ou a config está indisponível. */
  result: HeatResult | null;
}

export interface ResolvedHeat {
  heat: { id: string; eventId: string; name: string; scheduledAt: Date | null; timeZone: string };
  /** `CANCELED` só aparece com `includeNonPublic` (o ao vivo público nunca vê bateria cancelada). */
  status: LiveHeatStatus | 'CANCELED';
  /** Instante da largada efetiva (ms), ou null se ainda não largou. */
  startedAt: number | null;
  /** `fullName` e `bike` só servem à planilha oficial; nunca saem no DTO público. */
  people: Map<string, { displayName: string; fullName: string; bike: string; raceNumber: string; team: string | null; eventCategoryId: string }>;
  categories: ResolvedCategory[];
  /** Passagens, penalidades e DSQ efetivos de número ainda não identificado, agrupados por nº. */
  unresolved: UnresolvedGroupDto[];
}

export interface ResolveHeatOptions {
  /**
   * Painel do organizador (fase 6b): também resolve bateria cancelada e evento ainda não público (rascunho),
   * para contar o estado da categoria no dia. O ao vivo público nunca liga esta opção.
   */
  includeNonPublic?: boolean;
}

/**
 * Parte comum ao ao vivo da bateria e ao geral do dia (spec §5.1): carrega a bateria, escolhe a config de
 * cada categoria (a citada na largada; senão a mais alta) e chama o motor UMA vez por categoria, porque ele
 * recebe uma config por chamada. Devolve null para bateria inexistente e, sem `includeNonPublic`, para bateria
 * cancelada ou de evento não público.
 */
export async function resolveHeat(
  db: PrismaClient,
  heatId: string,
  log: LiveLogger = silentLogger,
  opts: ResolveHeatOptions = {},
): Promise<ResolvedHeat | null> {
  const heat = await db.heat.findUnique({
    where: { id: heatId },
    include: {
      event: { select: { status: true, timeZone: true } },
      categories: { select: { eventCategoryId: true, eventCategory: { select: { category: { select: { id: true, name: true } } } } } },
    },
  });
  if (!heat) return null;
  if (!opts.includeNonPublic) {
    if (heat.status === 'CANCELED') return null;
    if (heat.event.status !== 'PUBLISHED' && heat.event.status !== 'FINISHED') return null;
  }

  const registrationSelect = { id: true, raceNumber: true, team: true, bike: true, eventCategoryId: true, pilot: { select: { name: true } } } as const;
  const [settings, grid, eventRows] = await Promise.all([
    db.settings.findUnique({ where: { id: SETTINGS_ID }, select: { publicNameDisplay: true } }),
    db.gridPosition.findMany({
      where: { heatId },
      orderBy: { position: 'asc' },
      select: { registration: { select: registrationSelect } },
    }),
    db.timingEvent.findMany({ where: { heatId }, select: { id: true, type: true, registrationId: true, deviceTimestamp: true, payload: true } }),
  ]);
  const nameMode = settings?.publicNameDisplay ?? 'FULL_NAME';
  // Vínculos aplicados: a partir daqui, passagem "fora da lista" já vinculada tem o `registrationId` do vínculo.
  const events = resolveTimingEvents(toEngineEvents(eventRows));
  const effective = effectiveTimingEvents(events);
  // Status derivado dos lançamentos (mesma função da ingestão): não depende de a coluna já ter sido atualizada.
  const status = deriveHeatStatus(heat.status, events);
  const start = heatStart(events);
  const startEvent = start ? events.find((e) => e.id === start.startEventId) : undefined;
  const citedIds = startEvent?.payload?.configVersionIds ?? [];

  const heatEcIds = heat.categories.map((c) => c.eventCategoryId);
  // O grid é opcional: bateria sem grid lista os confirmados das categorias dela, pela ordem do nº de largada.
  const gridRegs =
    grid.length > 0
      ? grid.map((g) => g.registration)
      : (await db.registration.findMany({ where: { status: 'CONFIRMED', eventCategoryId: { in: heatEcIds } }, select: registrationSelect })).sort(
          (a, b) => a.raceNumber.localeCompare(b.raceNumber, 'pt-BR', { numeric: true }) || a.pilot.name.localeCompare(b.pilot.name, 'pt-BR'),
        );
  // Inscritos de fora do grid (ou da lista sem grid) com passagem efetiva (a pista identificou pelo nº ou houve vínculo): sem eles
  // as voltas sumiriam do resultado. Entram depois do grid, em qualquer status de inscrição.
  const gridIds = new Set(gridRegs.map((r) => r.id));
  const offGridIds = [...new Set(effective.flatMap((e) => (e.registrationId && !gridIds.has(e.registrationId) ? [e.registrationId] : [])))];
  const offGridRegs = offGridIds.length
    ? (
        await db.registration.findMany({
          where: { id: { in: offGridIds }, eventCategoryId: { in: heatEcIds } },
          select: { id: true, raceNumber: true, team: true, bike: true, eventCategoryId: true, pilot: { select: { name: true } } },
        })
      ).sort((a, b) => a.raceNumber.localeCompare(b.raceNumber, 'pt-BR', { numeric: true }) || a.id.localeCompare(b.id))
    : [];
  const allRegs = [...gridRegs, ...offGridRegs];

  const people = new Map(
    allRegs.map((r) => [
      r.id,
      {
        displayName: publicDisplayName(r.pilot.name, nameMode),
        fullName: r.pilot.name,
        bike: r.bike,
        raceNumber: r.raceNumber,
        team: r.team,
        eventCategoryId: r.eventCategoryId,
      },
    ]),
  );

  const unresolvedByNumber = new Map<string, TimingEventInput[]>();
  for (const e of effective) {
    const n = e.payload?.raceNumber;
    if (e.registrationId !== null || !n || (e.type !== 'LAP_PASS' && e.type !== 'PENALTY' && e.type !== 'DSQ')) continue;
    unresolvedByNumber.set(n, [...(unresolvedByNumber.get(n) ?? []), e]);
  }
  const unresolved: UnresolvedGroupDto[] = [...unresolvedByNumber]
    .map(([raceNumber, list]) => ({
      heatId: heat.id,
      heatName: heat.name,
      raceNumber,
      eventIds: list.map((e) => e.id),
      firstAt: list[0]!.deviceTimestamp,
      lastAt: list.at(-1)!.deviceTimestamp,
    }))
    .sort((a, b) => a.raceNumber.localeCompare(b.raceNumber, 'pt-BR', { numeric: true }));

  // Versões das regras: a citada na largada (congelada) ou, na falta dela, a de maior número.
  const versions = await db.raceConfigVersion.findMany({
    where: { eventCategoryId: { in: heatEcIds } },
    orderBy: { version: 'desc' },
    select: { id: true, eventCategoryId: true, config: true },
  });

  const categories: ResolvedCategory[] = heat.categories.map((hc) => {
    const catalog = hc.eventCategory.category;
    const own = allRegs.filter((r) => r.eventCategoryId === hc.eventCategoryId);
    const mine = versions.filter((v) => v.eventCategoryId === hc.eventCategoryId);
    const cited = mine.find((v) => citedIds.includes(v.id));
    const chosen = cited ?? mine[0];
    // Sem largada ainda não há config congelada: usar a mais alta é o normal (sem aviso a cada consulta).
    if (start && !cited) log.warn({ heatId, eventCategoryId: hc.eventCategoryId, configFallback: true }, 'ao vivo: usando a versão mais recente das regras');

    let config: MotocrossConfigV1 | null = null;
    if (chosen) {
      const parsed = raceConfigSchema.safeParse(chosen.config);
      // Só o motocross tem cálculo ao vivo por bateria; outra modalidade segue como "sem config".
      if (parsed.success) config = parsed.data.modality === 'MOTOCROSS' ? parsed.data : null;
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
    return { eventCategoryId: hc.eventCategoryId, categoryId: catalog.id, categoryName: catalog.name, own, config, configVersionId: config ? chosen!.id : null, result };
  });

  return {
    heat: { id: heat.id, eventId: heat.eventId, name: heat.name, scheduledAt: heat.scheduledAt, timeZone: heat.event.timeZone },
    status,
    startedAt: start?.startedAt ?? null,
    people,
    categories,
    unresolved,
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
  const dto = liveHeatFromResolved(resolved, version, now);
  return dto ? withOfficialCategories(db, resolved, dto) : null;
}

/**
 * Categorias oficiais no dia da bateria (spec §5.5): quando a revisão vigente da categoria existe, não foi
 * reaberta e congelou ESTA bateria, as linhas saem do snapshot (eventos que chegarem depois não mudam o que o
 * público vê). As demais categorias de uma bateria mista continuam ao vivo. O nome segue a forma pública
 * atual; `fullName` e `bike` do snapshot nunca saem daqui.
 */
async function withOfficialCategories(db: PrismaClient, resolved: ResolvedHeat, dto: LiveHeatDto): Promise<LiveHeatDto> {
  const day = dto.heat.day;
  if (day === null) return dto;
  // Só a última revisão de cada categoria no dia importa (a vigente, se não foi reaberta).
  const latest = await db.officialResult.findMany({
    where: { eventCategoryId: { in: resolved.categories.map((c) => c.eventCategoryId) }, day },
    orderBy: { revision: 'desc' },
    distinct: ['eventCategoryId'],
    select: { eventCategoryId: true, revision: true, reopenedAt: true, snapshot: true },
  });
  const frozen = new Map(
    latest.flatMap((o) => {
      if (o.reopenedAt !== null) return [];
      const snap = o.snapshot as unknown as AnyOfficialSnapshot;
      if (isEnduroSnapshot(snap)) return []; // Enduro não tem bateria
      const heat = snap.heats.find((h) => h.heatId === dto.heat.id);
      return heat ? [[o.eventCategoryId, { revision: o.revision, heat }] as const] : [];
    }),
  );
  if (frozen.size === 0) return dto;

  const settings = await db.settings.findUnique({ where: { id: SETTINGS_ID }, select: { publicNameDisplay: true } });
  const nameMode: PublicNameDisplay = settings?.publicNameDisplay ?? 'FULL_NAME';
  const catalogToEc = new Map(resolved.categories.map((c) => [c.categoryId, c.eventCategoryId]));
  const categories = dto.categories.map((c): LiveCategoryDto => {
    const official = frozen.get(catalogToEc.get(c.categoryId) ?? '');
    if (!official) return c;
    const rows: LiveRowDto[] = official.heat.rows.map((r) => ({
      position: r.position,
      raceNumber: r.raceNumber,
      displayName: publicDisplayName(r.fullName, nameMode),
      team: r.team,
      laps: r.laps,
      bestLapMs: r.bestLapMs,
      lastLapMs: null, // o snapshot não guarda a última volta
      totalTimeMs: r.totalTimeMs,
      gap: r.gap,
      status: r.status,
      penaltyMs: r.penaltyMs,
    }));
    return { ...c, rows, leaderLaps: rows.find((r) => r.position === 1)?.laps ?? 0, official: { revision: official.revision } };
  });
  return { ...dto, categories };
}

/**
 * Monta o DTO do ao vivo de uma bateria já resolvida. Separado de `computeLiveHeat` para o painel do
 * organizador (fase 6b) mostrar a mesma tabela também de evento em rascunho. Bateria cancelada não tem DTO.
 */
/** `withRegistrationId`: só para o painel (revisão); o ao vivo público não leva o id da inscrição. */
export function liveHeatFromResolved(resolved: ResolvedHeat, version: number, now: Date, { withRegistrationId = false } = {}): LiveHeatDto | null {
  const { heat, status, startedAt, people } = resolved;
  if (status === 'CANCELED') return null;

  const categories: LiveCategoryDto[] = [];
  const results: { finished: boolean; flagAt: number | null }[] = [];

  for (const rc of resolved.categories) {
    const base = { categoryId: rc.categoryId, categoryName: rc.categoryName };
    const { config } = rc;
    if (!config) {
      categories.push({ ...base, leaderLaps: 0, totalLaps: null, rows: [], unavailable: true, official: null });
      continue;
    }
    const totalLaps = config.finish.type === 'FIXED_LAPS' ? config.finish.laps : null;

    if (startedAt === null) {
      // Aguardando largada: a ordem do grid, sem tempos.
      const rows: LiveRowDto[] = rc.own.map((r) => ({
        ...(withRegistrationId ? { registrationId: r.id } : {}),
        position: null,
        raceNumber: r.raceNumber,
        displayName: people.get(r.id)!.displayName,
        team: r.team,
        laps: 0,
        bestLapMs: null,
        lastLapMs: null,
        totalTimeMs: null,
        gap: null,
        status: 'DNS',
        penaltyMs: 0,
      }));
      categories.push({ ...base, leaderLaps: 0, totalLaps, rows, unavailable: false, official: null });
      continue;
    }

    if (!rc.result) {
      categories.push({ ...base, leaderLaps: 0, totalLaps, rows: [], unavailable: false, official: null });
      continue;
    }

    const { result } = rc;
    results.push({ finished: result.finished, flagAt: result.flagAt });
    const rows = (result.categories[0]?.rows ?? []).map((r) => toRow(r, people, withRegistrationId));
    const leaderLaps = (result.categories[0]?.rows ?? []).find((r) => r.position === 1)?.laps ?? 0;
    categories.push({ ...base, leaderLaps, totalLaps, rows, unavailable: false, official: null });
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
