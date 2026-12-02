import type { Prisma } from '@mxpro/db';
import { type TimingEventInput, effectiveTimingEvents, heatStart } from '@mxpro/rules-engine';
import type { TimingWarning } from '@mxpro/shared';

type HeatStatus = 'SCHEDULED' | 'IN_PROGRESS' | 'FINISHED' | 'CANCELED';

const CONFIG_CHANGED_WARNING: TimingWarning = {
  code: 'CONFIG_CHANGED',
  message: 'As regras mudaram depois que o tablet baixou a bateria.',
};

/**
 * Status da bateria derivado dos lançamentos (função pura). Nunca recusa evento por causa do status:
 * o status é consequência dos eventos, não o contrário.
 * - cancelada continua cancelada (decisão do organizador, não da pista);
 * - bandeirada efetiva → FINISHED; largada efetiva → IN_PROGRESS;
 * - sem largada: passagens efetivas mantêm IN_PROGRESS; sem nada, uma bateria que já andou volta a SCHEDULED.
 */
export function deriveHeatStatus(current: HeatStatus, events: readonly TimingEventInput[]): HeatStatus {
  if (current === 'CANCELED') return 'CANCELED';
  const effective = effectiveTimingEvents(events);
  if (effective.some((e) => e.type === 'FINISH_FLAG')) return 'FINISHED';
  if (heatStart(events)) return 'IN_PROGRESS';
  if (effective.some((e) => e.type === 'LAP_PASS')) return 'IN_PROGRESS';
  return 'SCHEDULED';
}

/**
 * Chamado dentro da transação de recebimento de lançamentos (a bateria já está travada por quem chama).
 * Recalcula o status com todos os eventos da bateria; se mudou, atualiza e audita.
 */
export async function applyHeatStatus(tx: Prisma.TransactionClient, heatId: string, userId: string): Promise<TimingWarning[]> {
  const heat = await tx.heat.findUnique({ where: { id: heatId }, select: { status: true, categories: { select: { eventCategoryId: true } } } });
  if (!heat) return [];
  const rows = await tx.timingEvent.findMany({
    where: { heatId },
    select: { id: true, type: true, registrationId: true, deviceTimestamp: true, payload: true },
  });
  const events: TimingEventInput[] = rows.map((r) => ({
    id: r.id,
    type: r.type,
    registrationId: r.registrationId,
    deviceTimestamp: r.deviceTimestamp.getTime(),
    payload: (r.payload ?? {}) as TimingEventInput['payload'],
  }));

  const next = deriveHeatStatus(heat.status, events);
  if (next === heat.status) return [];

  await tx.heat.update({ where: { id: heatId }, data: { status: next } });
  await tx.auditLog.create({
    data: { entityType: 'heat', entityId: heatId, action: 'heat.status.timing', before: { status: heat.status }, after: { status: next }, userId },
  });

  const warnings: TimingWarning[] = [];
  // Só quando a bateria sai de SCHEDULED (largou): o tablet baixou as regras antes; conferimos se ainda valem.
  // Inclui SCHEDULED → FINISHED: bateria corrida inteira offline chega com largada e bandeirada no mesmo envio.
  if (heat.status === 'SCHEDULED' && next !== 'SCHEDULED') {
    const start = heatStart(events);
    const startEvent = start ? events.find((e) => e.id === start.startEventId) : undefined;
    if (startEvent) {
      const used = startEvent.payload?.configVersionIds ?? [];
      const current = await currentVersionIds(tx, heat.categories.map((c) => c.eventCategoryId));
      if (current.some((id) => !used.includes(id))) {
        await tx.auditLog.create({
          data: {
            entityType: 'heat',
            entityId: heatId,
            action: 'heat.start.config_mismatch',
            before: { configVersionIds: used },
            after: { configVersionIds: current },
            userId,
          },
        });
        warnings.push(CONFIG_CHANGED_WARNING);
      }
    }
  }
  return warnings;
}

/** Versão vigente de cada categoria = a de maior número. */
async function currentVersionIds(tx: Prisma.TransactionClient, eventCategoryIds: string[]): Promise<string[]> {
  const versions = await tx.raceConfigVersion.findMany({
    where: { eventCategoryId: { in: eventCategoryIds } },
    orderBy: { version: 'desc' },
    select: { id: true, eventCategoryId: true },
  });
  const latest = new Map<string, string>();
  for (const v of versions) if (!latest.has(v.eventCategoryId)) latest.set(v.eventCategoryId, v.id);
  return [...latest.values()];
}
