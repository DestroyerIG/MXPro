import type { Prisma, PrismaClient } from '@mxpro/db';
import { type EnduroConfigV1, computeEnduroDay, raceConfigSchema } from '@mxpro/rules-engine';
import { type EnduroGridDto, type EnduroGridRowDto, type EnduroOfficialSnapshot, isEnduroSnapshot, saveEnduroTimesSchema } from '@mxpro/shared';
import { AppError } from '../errors.ts';
import { existingEvent, fieldError } from '../events/event-guard.ts';
import { loadRevisions } from '../results/revisions.ts';

/**
 * Tempos digitados do Enduro (spec §6). Cada gravação é um registro novo em `enduro_stage_times`
 * (append-only: o banco recusa UPDATE/DELETE). O valor vigente de uma célula é o último registro dela;
 * `timeMs = null` é "apagado". O resultado do dia é derivado desses registros pelo motor de regras.
 */

type Db = PrismaClient | Prisma.TransactionClient;
type EventRow = Awaited<ReturnType<typeof existingEvent>>;

/** Cada dia `AAAA-MM-DD` de `startDate..endDate` (inclusive). */
export function enduroDays(event: Pick<EventRow, 'startDate' | 'endDate'>): string[] {
  const days: string[] = [];
  const end = event.endDate.getTime();
  for (let t = event.startDate.getTime(); t <= end; t += 86_400_000) days.push(new Date(t).toISOString().slice(0, 10));
  return days;
}

/** Último valor de cada célula (inscrição × especial) do dia, ignorando as apagadas. */
export async function currentEnduroTimes(db: Db, eventCategoryId: string, day: string): Promise<Map<string, Record<string, number>>> {
  const rows = await db.enduroStageTime.findMany({
    where: { eventCategoryId, day },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    select: { registrationId: true, specialKey: true, timeMs: true },
  });
  const out = new Map<string, Record<string, number>>();
  for (const r of rows) {
    const times = out.get(r.registrationId) ?? {};
    if (r.timeMs === null) delete times[r.specialKey];
    else times[r.specialKey] = r.timeMs;
    if (Object.keys(times).length > 0) out.set(r.registrationId, times);
    else out.delete(r.registrationId);
  }
  return out;
}

/** Categoria do evento, só Enduro, com a config vigente e o dia validado. */
export async function enduroContext(db: Db, eventId: string, eventCategoryId: string, day: string) {
  const event = await existingEvent(db as PrismaClient, eventId);
  const ec = await db.eventCategory.findFirst({ where: { id: eventCategoryId, eventId }, select: { id: true, modality: true, category: { select: { name: true } } } });
  if (!ec) throw new AppError(404, 'CATEGORY_NOT_FOUND', 'Categoria não encontrada.');
  if (ec.modality !== 'ENDURO') throw new AppError(409, 'NOT_ENDURO', 'Esta categoria não é de Enduro.');
  const days = enduroDays(event);
  if (!days.includes(day)) throw new AppError(404, 'ENDURO_DAY_NOT_FOUND', 'Este dia não faz parte do evento.');
  const latest = await db.raceConfigVersion.findFirst({ where: { eventCategoryId }, orderBy: { version: 'desc' }, select: { config: true } });
  if (!latest) throw new AppError(409, 'RULES_NOT_SET', 'Salve as regras da categoria antes de digitar os tempos.');
  const config = raceConfigSchema.parse(latest.config);
  if (config.modality !== 'ENDURO') throw new AppError(409, 'NOT_ENDURO', 'Esta categoria não é de Enduro.');
  return { ec, days, config: config as EnduroConfigV1 };
}

const raceOrder = (a: { raceNumber: string }, b: { raceNumber: string }) => a.raceNumber.localeCompare(b.raceNumber, 'pt-BR', { numeric: true });

/** Grade do dia: inscrições confirmadas, tempos vigentes e o resultado calculado. */
async function buildGrid(db: Db, eventId: string, eventCategoryId: string, day: string): Promise<EnduroGridDto> {
  const { ec, days, config } = await enduroContext(db, eventId, eventCategoryId, day);
  const [regs, times, frozenCount, revisions] = await Promise.all([
    db.registration.findMany({
      where: { eventCategoryId, status: 'CONFIRMED' },
      select: { id: true, raceNumber: true, team: true, bike: true, pilot: { select: { name: true } } },
    }),
    currentEnduroTimes(db, eventCategoryId, day),
    db.enduroStageTime.count({ where: { eventCategoryId } }),
    loadRevisions(db as PrismaClient, eventId, { eventCategoryId, day }),
  ]);
  const latest = revisions.get(`${eventCategoryId}|${day}`)?.at(-1) ?? null;
  const official = latest !== null && latest.reopenedAt === null;

  // Com oficial vigente a grade mostra o documento congelado (como o ao vivo do motocross), não a config e
  // as inscrições de agora, que podem ter mudado depois de oficializar. Snapshot sem linhas de Enduro (dado
  // antigo ou vazio) cai no cálculo atual.
  const stored = official ? (await db.officialResult.findUnique({ where: { id: latest.id }, select: { snapshot: true } }))?.snapshot : undefined;
  const snapshot = stored && isEnduroSnapshot(stored as unknown as EnduroOfficialSnapshot) ? (stored as unknown as EnduroOfficialSnapshot) : null;

  let specials: { key: string; name: string }[];
  let rows: EnduroGridRowDto[];
  if (snapshot) {
    specials = snapshot.specials;
    rows = [...snapshot.enduroRows].sort(raceOrder).map((r) => ({
      registrationId: r.registrationId,
      raceNumber: r.raceNumber,
      fullName: r.fullName,
      team: r.team,
      bike: r.bike,
      times: Object.fromEntries(snapshot.specials.flatMap((s, i) => (r.specials[i] === null || r.specials[i] === undefined ? [] : [[s.key, r.specials[i] as number]]))),
      result: { position: r.position, totalMs: r.totalMs, gapMs: r.gapMs, status: r.status, points: r.points },
    }));
  } else {
    specials = config.specials.map((s) => ({ key: s.key, name: s.name }));
    const sorted = [...regs].sort(raceOrder);
    const computed = new Map(
      computeEnduroDay(config, sorted.map((r) => ({ registrationId: r.id, raceNumber: r.raceNumber, times: times.get(r.id) ?? {} }))).map((r) => [r.registrationId, r]),
    );
    rows = sorted.map((r) => {
      const c = computed.get(r.id)!;
      return {
        registrationId: r.id,
        raceNumber: r.raceNumber,
        fullName: r.pilot.name,
        team: r.team,
        bike: r.bike,
        times: times.get(r.id) ?? {},
        result: { position: c.position, totalMs: c.totalMs, gapMs: c.gapMs, status: c.status, points: c.points },
      };
    });
  }
  return {
    eventCategoryId,
    categoryName: ec.category.name,
    day,
    days,
    specials,
    state: official ? 'OFFICIAL' : times.size > 0 ? 'READY' : 'PENDING',
    frozen: frozenCount > 0,
    rows,
    officialResultId: official ? latest.id : null,
  };
}

export const enduroGrid = (db: PrismaClient, eventId: string, eventCategoryId: string, day: string): Promise<EnduroGridDto> => buildGrid(db, eventId, eventCategoryId, day);

/**
 * Grava um lote de tempos. Tudo numa transação: descarta o que não mudou, exige motivo onde já havia valor
 * (correção), insere e audita. O lock de aviso serializa gravações da mesma categoria e dia, para dois
 * usuários na mesma célula nunca passarem os dois como "primeira digitação".
 */
export async function saveEnduroTimes(
  db: PrismaClient,
  eventId: string,
  eventCategoryId: string,
  day: string,
  body: unknown,
  userId: string,
): Promise<EnduroGridDto> {
  const { times } = saveEnduroTimesSchema.parse(body);
  await db.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`enduro:${eventCategoryId}:${day}`}))`;
    const { config } = await enduroContext(tx, eventId, eventCategoryId, day);

    const official = await tx.officialResult.findFirst({ where: { eventCategoryId, day }, orderBy: { revision: 'desc' }, select: { reopenedAt: true } });
    if (official && official.reopenedAt === null) throw new AppError(409, 'RESULT_OFFICIAL', 'Este resultado está oficializado. Reabra para corrigir.');

    const keys = new Set(config.specials.map((s) => s.key));
    const regIds = [...new Set(times.map((t) => t.registrationId))];
    const valid = new Set((await tx.registration.findMany({ where: { id: { in: regIds }, eventCategoryId, status: 'CONFIRMED' }, select: { id: true } })).map((r) => r.id));
    times.forEach((t, i) => {
      if (!valid.has(t.registrationId)) throw fieldError(`times.${i}.registrationId`, 'Inscrição não encontrada nesta categoria ou ainda não confirmada.');
      if (!keys.has(t.specialKey)) throw fieldError(`times.${i}.specialKey`, 'Especial não existe nas regras atuais da categoria.');
    });

    // Na mesma célula repetida no lote, vale a última.
    const cells = new Map<string, { index: number; item: (typeof times)[number] }>();
    times.forEach((item, index) => cells.set(`${item.registrationId}|${item.specialKey}`, { index, item }));

    const current = await currentEnduroTimes(tx, eventCategoryId, day);
    for (const { index, item } of cells.values()) {
      const before = current.get(item.registrationId)?.[item.specialKey] ?? null;
      if (before === item.timeMs) continue;
      if (before !== null && !item.reason) throw fieldError(`times.${index}.reason`, 'Informe o motivo para corrigir um tempo já digitado.');
      const row = await tx.enduroStageTime.create({
        data: { eventCategoryId, day, registrationId: item.registrationId, specialKey: item.specialKey, timeMs: item.timeMs, reason: item.reason ?? null, createdById: userId },
        select: { id: true },
      });
      if (before !== null) {
        await tx.auditLog.create({
          data: { entityType: 'enduro_time', entityId: row.id, action: 'time.correct', reason: item.reason ?? null, before: { timeMs: before }, after: { timeMs: item.timeMs }, userId },
        });
      }
    }
  });
  return buildGrid(db, eventId, eventCategoryId, day);
}
