import { type PrismaClient, SETTINGS_ID } from '@mxpro/db';
import { type StageInput, computeChampionshipStandings } from '@mxpro/rules-engine';
import {
  type CategoryStandingsDto,
  type ChampionshipStandingsDto,
  type AnyOfficialSnapshot,
  type PublicNameDisplay,
  type StandingsRowDto,
  publicDisplayName,
} from '@mxpro/shared';
import { AppError } from '../errors.ts';
import { getChampionship } from '../events/championships.service.ts';

/**
 * Ranking do campeonato (fase 7, spec §5.1 e §7.2). Única fonte: os resultados oficiais VIGENTES das
 * etapas que contam. Os pontos vêm prontos do snapshot; o cálculo (descarte, desempate) é do motor.
 * Painel, área do piloto, PDF e planilha usam esta mesma função.
 */

/** FULL = nome completo (painel); PUBLIC = regra de nome público das configurações (piloto, arquivos). */
export type NameMode = 'FULL' | 'PUBLIC';

export const standingsCategoryNotFound = () =>
  new AppError(404, 'STANDINGS_CATEGORY_NOT_FOUND', 'Categoria não encontrada neste campeonato.');

/** Evento que conta como etapa: do campeonato, com número de etapa, e nem rascunho nem cancelado. */
export const countingEvents = (championshipId: string) => ({
  championshipId,
  stageNumber: { not: null },
  status: { notIn: ['DRAFT' as const, 'CANCELED' as const] },
});

const collator = new Intl.Collator('pt-BR', { sensitivity: 'base' });

/** Empatados: nº de largada numérico, depois como texto ("09" antes de "9"), depois nome. */
function tieOrder(a: StandingsRowDto, b: StandingsRowDto): number {
  const text = a.raceNumber < b.raceNumber ? -1 : a.raceNumber > b.raceNumber ? 1 : 0;
  return Number(a.raceNumber) - Number(b.raceNumber) || text || collator.compare(a.name, b.name);
}

export async function championshipStandings(
  db: PrismaClient,
  championshipId: string,
  opts: { nameMode: NameMode; now: Date; categoryId?: string },
): Promise<ChampionshipStandingsDto> {
  const championship = await getChampionship(db, championshipId);

  const [events, officials, settings] = await Promise.all([
    db.event.findMany({
      where: countingEvents(championshipId),
      select: { id: true, name: true, stageNumber: true, categories: { select: { category: { select: { id: true, name: true } } } } },
      orderBy: { stageNumber: 'asc' },
    }),
    // Vigente = não reaberto. Só a revisão mais recente pode estar assim; o filtro abaixo garante mesmo assim.
    db.officialResult.findMany({
      where: { reopenedAt: null, event: countingEvents(championshipId) },
      select: { eventId: true, eventCategoryId: true, day: true, revision: true, snapshot: true, eventCategory: { select: { categoryId: true } } },
    }),
    opts.nameMode === 'PUBLIC' ? db.settings.findUnique({ where: { id: SETTINGS_ID }, select: { publicNameDisplay: true } }) : null,
  ]);
  const nameDisplay: PublicNameDisplay = opts.nameMode === 'PUBLIC' ? (settings?.publicNameDisplay ?? 'FULL_NAME') : 'FULL_NAME';

  // Categorias do campeonato: as oferecidas em alguma etapa que conta.
  const categoryNames = new Map<string, string>();
  for (const e of events) for (const ec of e.categories) categoryNames.set(ec.category.id, ec.category.name);
  if (opts.categoryId !== undefined && !categoryNames.has(opts.categoryId)) throw standingsCategoryNotFound();

  // Uma revisão por (categoria do evento, dia): a maior.
  const latest = new Map<string, (typeof officials)[number]>();
  for (const o of officials) {
    const key = `${o.eventCategoryId}|${o.day}`;
    const current = latest.get(key);
    if (!current || current.revision < o.revision) latest.set(key, o);
  }

  const stageOf = new Map(events.map((e) => [e.id, e.stageNumber!]));
  const registrationIds = new Set<string>();
  for (const o of latest.values()) for (const r of (o.snapshot as unknown as AnyOfficialSnapshot).dayStandings) registrationIds.add(r.registrationId);
  const registrations = await db.registration.findMany({
    where: { id: { in: [...registrationIds] } },
    select: { id: true, pilotId: true, raceNumber: true, team: true, pilot: { select: { name: true } } },
  });
  const registrationById = new Map(registrations.map((r) => [r.id, r]));

  // categoryId → stageNumber → pilotId → pontos e posições (somando os dias).
  const byCategory = new Map<string, Map<number, Map<string, { points: number; heatPositions: (number | null)[] }>>>();
  // categoryId → pilotId → dados de exibição da maior etapa em que aparece.
  const display = new Map<string, Map<string, { stageNumber: number; raceNumber: string; team: string | null; name: string }>>();
  for (const o of latest.values()) {
    const categoryId = o.eventCategory.categoryId;
    const stageNumber = stageOf.get(o.eventId);
    // Etapa renumerada/cancelada entre as duas leituras: ignora o resultado em vez de quebrar.
    if (stageNumber === undefined) continue;
    const stages = byCategory.get(categoryId) ?? new Map();
    byCategory.set(categoryId, stages);
    const pilots = stages.get(stageNumber) ?? new Map();
    stages.set(stageNumber, pilots);
    const shown = display.get(categoryId) ?? new Map();
    display.set(categoryId, shown);
    for (const r of (o.snapshot as unknown as AnyOfficialSnapshot).dayStandings) {
      const reg = registrationById.get(r.registrationId);
      if (!reg) continue;
      const entry = pilots.get(reg.pilotId) ?? { points: 0, heatPositions: [] };
      entry.points += r.totalPoints;
      entry.heatPositions.push(...r.heats.map((h) => h?.position ?? null));
      pilots.set(reg.pilotId, entry);
      const prev = shown.get(reg.pilotId);
      if (!prev || prev.stageNumber < stageNumber) {
        shown.set(reg.pilotId, { stageNumber, raceNumber: reg.raceNumber, team: reg.team, name: reg.pilot.name });
      }
    }
  }

  const rules = { discardCount: championship.discardCount, tiebreak: championship.tiebreak };
  const categories: CategoryStandingsDto[] = [...categoryNames]
    .filter(([id]) => opts.categoryId === undefined || id === opts.categoryId)
    .sort(([, a], [, b]) => collator.compare(a, b))
    .map(([categoryId, categoryName]) => {
      const held = byCategory.get(categoryId) ?? new Map();
      const input: StageInput[] = [...held].map(([stageNumber, pilots]) => ({
        stageNumber,
        pilots: [...pilots].map(([pilotId, p]) => ({ pilotId, ...p })),
      }));
      const shown = display.get(categoryId)!;
      const rows: StandingsRowDto[] = computeChampionshipStandings(rules, input).map((r) => {
        const d = shown.get(r.pilotId)!;
        return {
          position: r.position,
          pilotId: r.pilotId,
          raceNumber: d.raceNumber,
          name: publicDisplayName(d.name, nameDisplay),
          team: d.team,
          total: r.total,
          stages: r.stages,
          wins: r.wins,
          podiums: r.podiums,
        };
      });
      // O motor já ordena; só a ordem DENTRO de cada empate muda (a posição não).
      rows.sort((a, b) => a.position - b.position || tieOrder(a, b));
      return {
        categoryId,
        categoryName,
        stages: events.map((e) => ({ stageNumber: e.stageNumber!, eventId: e.id, eventName: e.name, held: held.has(e.stageNumber!) })),
        rows,
      };
    });

  let updatedAfterStage: number | null = null;
  for (const stages of byCategory.values()) for (const s of stages.keys()) updatedAfterStage = Math.max(updatedAfterStage ?? s, s);

  return { championship, updatedAfterStage, computedAt: opts.now.getTime(), categories };
}
