import type { Prisma, PrismaClient } from '@mxpro/db';
import { DEFAULT_CH_PENALTY, type EnduroConfigV1, type EnduroEntry, computeEnduroDay, raceConfigSchema } from '@mxpro/rules-engine';
import {
  CONTROL_KEY_PREFIX,
  type EnduroGridDto,
  type EnduroGridRowDto,
  type EnduroOfficialSnapshot,
  isEnduroSnapshot,
  saveEnduroTimesSchema,
} from '@mxpro/shared';
import { AppError } from '../errors.ts';
import { existingEvent, fieldError } from '../events/event-guard.ts';
import { loadRevisions } from '../results/revisions.ts';
import { utcMsToZonedMinuteOfDay } from './zoned-time.ts';

/**
 * Tempos digitados do Enduro (spec §6). Cada gravação é um registro novo em `enduro_stage_times`
 * (append-only: o banco recusa UPDATE/DELETE). O valor vigente de uma célula é o último registro dela;
 * `timeMs = null` é "apagado". O resultado do dia é derivado desses registros pelo motor de regras.
 *
 * A passagem num controle de horário (CH) usa a mesma tabela: `specialKey` é a chave `ch_…` do CH e
 * `timeMs` é o minuto do dia (fuso do evento) × 60 000. Assim correção com motivo, auditoria, bloqueio do
 * grid e oficialização valem igual para especiais e CH.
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

/** Separa as células vigentes de uma inscrição: tempos de especial (ms) e passagens de CH (minuto do dia). */
export function splitEnduroCells(cells: Record<string, number> = {}): { times: Record<string, number>; controls: Record<string, number> } {
  const times: Record<string, number> = {};
  const controls: Record<string, number> = {};
  for (const [key, value] of Object.entries(cells)) {
    if (key.startsWith(CONTROL_KEY_PREFIX)) controls[key] = Math.floor(value / 60_000);
    else times[key] = value;
  }
  return { times, controls };
}

/**
 * Largada de cada inscrição no grid do dia, ou null se o grid não foi gerado. Inscrição fora do grid não
 * aparece no mapa.
 */
export async function enduroStarts(db: Db, eventCategoryId: string, day: string): Promise<Map<string, Date> | null> {
  const list = await db.enduroStartList.findUnique({
    where: { eventCategoryId_day: { eventCategoryId, day: new Date(`${day}T00:00:00Z`) } },
    select: { positions: { select: { registrationId: true, startAt: true } } },
  });
  return list ? new Map(list.positions.map((p) => [p.registrationId, p.startAt])) : null;
}

/** Entrada do motor para uma inscrição: especiais, passagens nos CH e o minuto de largada (truncado). */
export function enduroEntry(
  reg: { id: string; raceNumber: string },
  cells: Record<string, number> | undefined,
  starts: Map<string, Date> | null,
  timeZone: string,
): EnduroEntry {
  const { times, controls } = splitEnduroCells(cells);
  const startAt = starts?.get(reg.id);
  return { registrationId: reg.id, raceNumber: reg.raceNumber, times, controls, startMinute: startAt ? utcMsToZonedMinuteOfDay(startAt.getTime(), timeZone) : null };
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
  return { event, ec, days, config: config as EnduroConfigV1 };
}

const raceOrder = (a: { raceNumber: string }, b: { raceNumber: string }) => a.raceNumber.localeCompare(b.raceNumber, 'pt-BR', { numeric: true });

/** Grade do dia: inscrições confirmadas, tempos vigentes e o resultado calculado. */
async function buildGrid(db: Db, eventId: string, eventCategoryId: string, day: string): Promise<EnduroGridDto> {
  const { event, ec, days, config } = await enduroContext(db, eventId, eventCategoryId, day);
  const [regs, times, frozenCount, revisions, starts] = await Promise.all([
    db.registration.findMany({
      where: { eventCategoryId, status: 'CONFIRMED' },
      select: { id: true, raceNumber: true, team: true, bike: true, pilot: { select: { name: true } } },
    }),
    currentEnduroTimes(db, eventCategoryId, day),
    db.enduroStageTime.count({ where: { eventCategoryId } }),
    loadRevisions(db as PrismaClient, eventId, { eventCategoryId, day }),
    enduroStarts(db, eventCategoryId, day),
  ]);
  const latest = revisions.get(`${eventCategoryId}|${day}`)?.at(-1) ?? null;
  const official = latest !== null && latest.reopenedAt === null;

  // Com oficial vigente a grade mostra o documento congelado (como o ao vivo do motocross), não a config e
  // as inscrições de agora, que podem ter mudado depois de oficializar. Snapshot sem linhas de Enduro (dado
  // antigo ou vazio) cai no cálculo atual.
  const stored = official ? (await db.officialResult.findUnique({ where: { id: latest.id }, select: { snapshot: true } }))?.snapshot : undefined;
  const snapshot = stored && isEnduroSnapshot(stored as unknown as EnduroOfficialSnapshot) ? (stored as unknown as EnduroOfficialSnapshot) : null;

  let specials: EnduroGridDto['specials'];
  let controls: EnduroGridDto['controls'];
  let chPenalty: EnduroGridDto['chPenalty'];
  let rows: EnduroGridRowDto[];
  if (snapshot) {
    // Snapshot antigo (antes dos CH) não tem os campos de CH: lido como "sem CH".
    specials = snapshot.specials;
    controls = snapshot.controls ?? [];
    chPenalty = snapshot.chPenalty ?? { ...DEFAULT_CH_PENALTY };
    rows = [...snapshot.enduroRows].sort(raceOrder).map((r) => ({
      registrationId: r.registrationId,
      raceNumber: r.raceNumber,
      fullName: r.fullName,
      team: r.team,
      bike: r.bike,
      times: Object.fromEntries(snapshot.specials.flatMap((s, i) => (r.specials[i] === null || r.specials[i] === undefined ? [] : [[s.key, r.specials[i] as number]]))),
      startAt: r.startAt ?? null,
      controls: Object.fromEntries(controls.flatMap((c, i) => (r.passages?.[i] === null || r.passages?.[i] === undefined ? [] : [[c.key, r.passages[i] as number]]))),
      result: {
        position: r.position,
        totalMs: r.totalMs,
        gapMs: r.gapMs,
        status: r.status,
        points: r.points,
        chPenaltyMs: r.chPenaltyMs ?? 0,
        controls: r.controls ?? controls.map(() => null),
      },
    }));
  } else {
    specials = config.specials.map((s) => ({ key: s.key, name: s.name }));
    controls = config.controls.map((c) => ({ key: c.key, name: c.name, idealOffsetMinutes: c.idealOffsetMinutes }));
    chPenalty = { ...config.chPenalty };
    const sorted = [...regs].sort(raceOrder);
    const computed = new Map(computeEnduroDay(config, sorted.map((r) => enduroEntry(r, times.get(r.id), starts, event.timeZone))).map((r) => [r.registrationId, r]));
    rows = sorted.map((r) => {
      const c = computed.get(r.id)!;
      const cells = splitEnduroCells(times.get(r.id));
      // Só os CH da config vigente (passagem de CH removido das regras fica guardada, mas não aparece).
      const controlCells = Object.fromEntries(config.controls.flatMap((k) => (k.key in cells.controls ? [[k.key, cells.controls[k.key]!]] : [])));
      return {
        registrationId: r.id,
        raceNumber: r.raceNumber,
        fullName: r.pilot.name,
        team: r.team,
        bike: r.bike,
        times: cells.times,
        startAt: starts?.get(r.id)?.toISOString() ?? null,
        controls: controlCells,
        result: { position: c.position, totalMs: c.totalMs, gapMs: c.gapMs, status: c.status, points: c.points, chPenaltyMs: c.chPenaltyMs, controls: c.controls },
      };
    });
  }
  return {
    eventCategoryId,
    categoryName: ec.category.name,
    day,
    days,
    specials,
    controls,
    chPenalty,
    startGridGenerated: starts !== null,
    timeZone: event.timeZone,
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

    const keys = new Set([...config.specials.map((s) => s.key), ...config.controls.map((c) => c.key)]);
    const regIds = [...new Set(times.map((t) => t.registrationId))];
    const valid = new Set((await tx.registration.findMany({ where: { id: { in: regIds }, eventCategoryId, status: 'CONFIRMED' }, select: { id: true } })).map((r) => r.id));
    times.forEach((t, i) => {
      if (!valid.has(t.registrationId)) throw fieldError(`times.${i}.registrationId`, 'Inscrição não encontrada nesta categoria ou ainda não confirmada.');
      if (!keys.has(t.specialKey)) {
        const control = t.specialKey.startsWith(CONTROL_KEY_PREFIX);
        throw fieldError(`times.${i}.specialKey`, control ? 'CH não existe nas regras atuais da categoria.' : 'Especial não existe nas regras atuais da categoria.');
      }
    });

    // CH só com grid de largada: a passagem bloqueia o grid do dia (como qualquer tempo), e sem largada o CH não
    // conta. Apagar (null) continua permitido, para limpar dado lançado errado.
    const controlEntries = times.map((t, i) => ({ t, i })).filter(({ t }) => t.specialKey.startsWith(CONTROL_KEY_PREFIX) && t.timeMs !== null);
    if (controlEntries.length > 0) {
      const starts = await enduroStarts(tx, eventCategoryId, day);
      if (!starts) throw new AppError(409, 'ENDURO_GRID_REQUIRED', 'Gere o grid de largada antes de lançar os CH.');
      const outside = controlEntries.find(({ t }) => !starts.has(t.registrationId));
      if (outside) {
        const message = 'Este piloto não está no grid de largada do dia.';
        throw new AppError(409, 'ENDURO_NOT_IN_GRID', message, [{ field: `times.${outside.i}.registrationId`, message }]);
      }
    }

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
