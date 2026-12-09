import type { Prisma, PrismaClient } from '@mxpro/db';
import { computeEnduroDay } from '@mxpro/rules-engine';
import type { EnduroOfficialRow, EnduroOfficialSnapshot, EnduroTimeCorrection, OfficialDayRow } from '@mxpro/shared';
import { currentEnduroTimes, effectiveStartAt, enduroContext, enduroEntry, enduroStarts } from '../enduro/enduro-times.service.ts';

/**
 * Snapshot oficial do Enduro (spec §6.5). O cálculo é o `computeEnduroDay` (o mesmo da grade); aqui só se
 * monta o documento congelado. `dayStandings` leva UMA célula sintética `enduro-day` por piloto, para o
 * ranking do campeonato e o histórico do piloto contarem a posição do dia sem saber que é Enduro.
 */

type Db = PrismaClient | Prisma.TransactionClient;

/** Id da "bateria" sintética que representa o dia inteiro do Enduro em `dayStandings[i].heats`. */
export const ENDURO_DAY_HEAT_ID = 'enduro-day';

/**
 * Correções de tempo do dia: os registros de `enduro_stage_times` que substituíram ou apagaram um valor
 * anterior da mesma célula (todos carregam motivo obrigatório). Fonte única, a própria tabela append-only;
 * o `AuditLog` `time.correct` grava os mesmos fatos e não é lido aqui para não duplicar.
 */
async function enduroCorrections(
  db: Db,
  eventCategoryId: string,
  day: string,
  specials: { key: string; name: string }[],
  controls: { key: string; name: string }[],
): Promise<EnduroTimeCorrection[]> {
  const names = new Map([...specials, ...controls].map((s) => [s.key, s.name]));
  const controlKeys = new Set(controls.map((c) => c.key));
  const rows = await db.enduroStageTime.findMany({
    where: { eventCategoryId, day, specialKey: { in: [...names.keys()] } },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    select: { registrationId: true, specialKey: true, timeMs: true, reason: true, createdAt: true, registration: { select: { raceNumber: true, pilot: { select: { name: true } } } } },
  });
  const last = new Map<string, number | null>();
  const list: EnduroTimeCorrection[] = [];
  for (const r of rows) {
    const cell = `${r.registrationId}|${r.specialKey}`;
    const before = last.get(cell) ?? null;
    last.set(cell, r.timeMs);
    if (before === null || !r.reason) continue;
    list.push({
      raceNumber: r.registration.raceNumber,
      fullName: r.registration.pilot.name,
      specialName: names.get(r.specialKey)!,
      kind: controlKeys.has(r.specialKey) ? 'CONTROL' : 'SPECIAL',
      beforeMs: before,
      afterMs: r.timeMs,
      reason: r.reason,
      at: r.createdAt.getTime(),
    });
  }
  return list;
}

/** Corte do snapshot: nº de registros de tempo do (categoria, dia) e o instante do último. */
export async function enduroStamps(db: Db, eventCategoryId: string, day: string): Promise<{ eventCount: number; lastEventReceivedAt: Date | null }> {
  const agg = await db.enduroStageTime.aggregate({ where: { eventCategoryId, day }, _count: { _all: true }, _max: { createdAt: true } });
  return { eventCount: agg._count._all, lastEventReceivedAt: agg._max.createdAt };
}

/** Snapshot do dia a partir dos tempos vigentes. Não grava nada. */
export async function buildEnduroSnapshot(db: Db, eventId: string, eventCategoryId: string, day: string): Promise<EnduroOfficialSnapshot> {
  const { config } = await enduroContext(db, eventId, eventCategoryId, day);
  // Consultas em sequência: dentro da transação de oficializar o cliente é um só, e consultas paralelas no mesmo
  // cliente `pg` são enfileiradas com aviso de depreciação (viram erro no pg@9).
  const ec = await db.eventCategory.findFirstOrThrow({
    where: { id: eventCategoryId, eventId },
    select: { category: { select: { id: true, name: true } }, event: { select: { id: true, name: true, timeZone: true } } },
  });
  const regs = await db.registration.findMany({
    where: { eventCategoryId, status: 'CONFIRMED' },
    select: { id: true, raceNumber: true, team: true, bike: true, pilot: { select: { name: true } } },
  });
  const times = await currentEnduroTimes(db, eventCategoryId, day);
  const starts = await enduroStarts(db, eventCategoryId, day);
  // Todo inscrito confirmado entra, como na grade: quem não tem tempo (em alguma ou em todas as especiais) fica
  // como "Não completou", abaixo de quem completou, sem posição e com 0 ponto (spec G4).
  const people = new Map(regs.map((r) => [r.id, r]));
  const entries = new Map([...people.values()].map((r) => [r.id, enduroEntry(r, times.get(r.id), starts, ec.event.timeZone)]));
  const computed = computeEnduroDay(config, [...entries.values()]);

  const enduroRows: EnduroOfficialRow[] = computed.map((c) => {
    const who = people.get(c.registrationId)!;
    const passages = entries.get(c.registrationId)!.controls ?? {};
    return {
      position: c.position,
      registrationId: c.registrationId,
      raceNumber: who.raceNumber,
      fullName: who.pilot.name,
      team: who.team,
      bike: who.bike,
      specials: c.specials,
      totalMs: c.totalMs,
      gapMs: c.gapMs,
      status: c.status,
      points: c.points,
      startAt: effectiveStartAt(c.registrationId, times.get(c.registrationId), starts, day, ec.event.timeZone),
      passages: config.controls.map((k) => passages[k.key] ?? null),
      controls: c.controls,
      chPenaltyMs: c.chPenaltyMs,
    };
  });
  const dayStandings: OfficialDayRow[] = enduroRows.map((r) => ({
    position: r.position,
    registrationId: r.registrationId,
    raceNumber: r.raceNumber,
    fullName: r.fullName,
    team: r.team,
    bike: r.bike,
    totalPoints: r.points,
    heats: [{ heatId: ENDURO_DAY_HEAT_ID, status: r.status === 'FINISHED' ? 'CLASSIFIED' : 'NOT_CLASSIFIED', position: r.position, points: r.points }],
  }));

  return {
    schemaVersion: 1,
    kind: 'ENDURO',
    event: ec.event,
    category: { eventCategoryId, categoryId: ec.category.id, name: ec.category.name },
    day,
    specials: config.specials.map((s) => ({ key: s.key, name: s.name })),
    controls: config.controls.map((c) => ({ key: c.key, name: c.name, idealOffsetMinutes: c.idealOffsetMinutes })),
    chPenalty: { ...config.chPenalty },
    enduroRows,
    dayStandings,
    corrections: await enduroCorrections(db, eventCategoryId, day, config.specials, config.controls),
  };
}
