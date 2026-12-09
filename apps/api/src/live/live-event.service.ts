import type { PrismaClient } from '@mxpro/db';
import { type TimingEventInput, effectiveTimingEvents, heatStart } from '@mxpro/rules-engine';
import { type LiveEventDto, type LiveHeatStatus, type LiveHeatSummaryDto, eventDayKey } from '@mxpro/shared';
import { enduroDays } from '../enduro/enduro-times.service.ts';
import { listSponsors } from '../events/sponsors.service.ts';
import { deriveHeatStatus } from '../timing/heat-status.ts';

/** Evento visível ao público: só publicado ou encerrado. */
export const PUBLIC_EVENT_STATUSES = ['PUBLISHED', 'FINISHED'] as const;

const isoDate = (d: Date) => d.toISOString().slice(0, 10);

/**
 * Página do evento ao vivo (spec §5.2): categorias, baterias (sem as canceladas), dias, patrocinadores e a
 * bateria "no ar". Só lê. Devolve null para evento inexistente ou não público.
 */
export async function computeLiveEvent(
  db: PrismaClient,
  eventId: string,
  _now: Date,
  /** Versão atual de cada bateria (a do hub); 0 = nunca calculada. O cliente em polling compara para saber o que rebuscar. */
  versionOf: (heatId: string) => number = () => 0,
): Promise<LiveEventDto | null> {
  const event = await db.event.findFirst({
    where: { id: eventId, status: { in: [...PUBLIC_EVENT_STATUSES] } },
    include: {
      categories: { select: { modality: true, category: { select: { id: true, name: true } } } },
      heats: {
        where: { status: { not: 'CANCELED' } },
        select: { id: true, name: true, status: true, scheduledAt: true, categories: { select: { eventCategory: { select: { categoryId: true } } } } },
      },
    },
  });
  if (!event) return null;

  const rows = await db.timingEvent.findMany({
    where: { heatId: { in: event.heats.map((h) => h.id) } },
    select: { heatId: true, id: true, type: true, registrationId: true, deviceTimestamp: true, payload: true },
  });
  const byHeat = new Map<string, TimingEventInput[]>();
  for (const r of rows) {
    const list = byHeat.get(r.heatId) ?? [];
    list.push({ id: r.id, type: r.type, registrationId: r.registrationId, deviceTimestamp: r.deviceTimestamp.getTime(), payload: (r.payload ?? {}) as TimingEventInput['payload'] });
    byHeat.set(r.heatId, list);
  }

  const summaries = event.heats.map((h) => {
    const events = byHeat.get(h.id) ?? [];
    const status = deriveHeatStatus(h.status, events) as LiveHeatStatus;
    const startedAt = heatStart(events)?.startedAt ?? null;
    const flags = effectiveTimingEvents(events).filter((e) => e.type === 'FINISH_FLAG').map((e) => e.deviceTimestamp);
    const scheduledAt = h.scheduledAt?.getTime() ?? null;
    const base = startedAt ?? scheduledAt;
    const dto: LiveHeatSummaryDto = {
      id: h.id,
      name: h.name,
      status,
      scheduledAt,
      startedAt,
      day: base === null ? null : eventDayKey(base, event.timeZone),
      categoryIds: h.categories.map((c) => c.eventCategory.categoryId),
      version: versionOf(h.id),
    };
    return { dto, flagAt: flags.length ? Math.max(...flags) : null };
  });

  const orderKey = (s: LiveHeatSummaryDto) => s.startedAt ?? s.scheduledAt ?? Number.POSITIVE_INFINITY;
  summaries.sort((a, b) => orderKey(a.dto) - orderKey(b.dto) || a.dto.name.localeCompare(b.dto.name, 'pt-BR'));

  // No ar: a bateria em andamento que largou por último; senão, a que recebeu a bandeirada mais recente.
  const inProgress = summaries.filter((s) => s.dto.status === 'IN_PROGRESS').sort((a, b) => (b.dto.startedAt ?? 0) - (a.dto.startedAt ?? 0));
  const finished = summaries.filter((s) => s.dto.status === 'FINISHED').sort((a, b) => (b.flagAt ?? 0) - (a.flagAt ?? 0));
  const onAir = inProgress[0] ?? finished[0] ?? null;

  const sponsors = (await listSponsors(db, eventId)).map(({ name, logoUrl }) => ({ name, logoUrl }));
  // Revisões vigentes: as não reabertas (só a última de cada categoria no dia pode estar assim).
  const officials = (
    await db.officialResult.findMany({
      where: { eventId, reopenedAt: null },
      select: { day: true, revision: true, eventCategory: { select: { categoryId: true } } },
    })
  )
    .map((o) => ({ categoryId: o.eventCategory.categoryId, day: o.day, revision: o.revision }))
    .sort((a, b) => a.day.localeCompare(b.day) || a.categoryId.localeCompare(b.categoryId));
  // Dias: os das baterias, os com resultado oficial vigente e, com categoria de Enduro (sem bateria), todos os dias
  // do evento: o ao vivo do Enduro mostra a classificação provisória dos tempos digitados.
  const enduro = event.categories.some((c) => c.modality === 'ENDURO') ? enduroDays(event) : [];
  const days = [...new Set([...summaries.flatMap((s) => (s.dto.day ? [s.dto.day] : [])), ...officials.map((o) => o.day), ...enduro])].sort();

  return {
    id: event.id,
    name: event.name,
    venue: event.venue,
    city: event.city,
    state: event.state,
    timeZone: event.timeZone,
    startDate: isoDate(event.startDate),
    endDate: isoDate(event.endDate),
    categories: event.categories.map((c) => ({ ...c.category, modality: c.modality === 'ENDURO' ? ('ENDURO' as const) : ('MOTOCROSS' as const) })).sort((a, b) => a.name.localeCompare(b.name, 'pt-BR')),
    heats: summaries.map((s) => s.dto),
    days,
    onAirHeatId: onAir?.dto.id ?? null,
    sponsors,
    boardAlternatesEnduro: event.boardAlternatesEnduro,
    officials,
  };
}

/**
 * Evento "atual" para o link curto: o que contém hoje (no fuso dele); senão o de início mais próximo de hoje,
 * no futuro ou no passado. null se não há evento público.
 */
export async function findCurrentLiveEventId(db: PrismaClient, now: Date): Promise<string | null> {
  const events = await db.event.findMany({
    where: { status: { in: [...PUBLIC_EVENT_STATUSES] } },
    select: { id: true, startDate: true, endDate: true, timeZone: true },
  });
  const dayMs = (iso: string) => Date.parse(`${iso}T00:00:00Z`);
  let nearest: { id: string; distance: number } | null = null;
  for (const e of events) {
    const today = dayMs(eventDayKey(now.getTime(), e.timeZone));
    const start = dayMs(isoDate(e.startDate));
    const end = dayMs(isoDate(e.endDate));
    if (today >= start && today <= end) return e.id;
    const distance = Math.abs(start - today);
    if (!nearest || distance < nearest.distance) nearest = { id: e.id, distance };
  }
  return nearest?.id ?? null;
}
