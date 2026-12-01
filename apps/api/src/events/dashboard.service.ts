import type { PrismaClient } from '@mxpro/db';
import { type EventDashboardDto, MODALITIES } from '@mxpro/shared';
import { byName } from './event-guard.ts';
import { activeWhere } from '../registrations/registrations.service.ts';
import { getEvent } from './events.service.ts';

/**
 * Painel do evento: tudo o que a tela inicial do organizador mostra, numa resposta só.
 *
 * Inscritos = confirmadas + reservas aguardando Pix ainda no prazo; pagos = confirmadas.
 * Bateria com pilotos inscritos fica "grid pendente" até o grid existir (próximo passo);
 * sem pilotos, "aguardando".
 */
export async function getEventDashboard(db: PrismaClient, eventId: string, now: Date): Promise<EventDashboardDto> {
  const event = await getEvent(db, eventId, now); // 404 se não existir

  const [categories, heats, active, paid] = await Promise.all([
    db.eventCategory.findMany({ where: { eventId }, include: { category: { select: { name: true } } } }),
    db.heat.findMany({
      where: { eventId, status: { in: ['SCHEDULED', 'IN_PROGRESS'] } },
      include: { categories: { include: { eventCategory: { include: { category: { select: { name: true } } } } } } },
      orderBy: [{ scheduledAt: { sort: 'asc', nulls: 'last' } }, { name: 'asc' }],
    }),
    db.registration.groupBy({ by: ['eventCategoryId'], where: { eventId, ...activeWhere(now) }, _count: { _all: true } }),
    db.registration.count({ where: { eventId, status: 'CONFIRMED' } }),
  ]);
  const activeBy = new Map(active.map((a) => [a.eventCategoryId, a._count._all]));
  const total = active.reduce((sum, a) => sum + a._count._all, 0);

  const used = new Set(categories.map((c) => c.modality));
  return {
    event,
    modalities: MODALITIES.filter((m) => used.has(m)), // ordem fixa do escopo, sem repetir
    registrations: { total, paid },
    heatCount: event.heatCount,
    upcomingHeats: heats.map((h) => {
      const pilotCount = h.categories.reduce((sum, hc) => sum + (activeBy.get(hc.eventCategoryId) ?? 0), 0);
      return {
        id: h.id,
        name: h.name,
        scheduledAt: h.scheduledAt?.toISOString() ?? null,
        categoryNames: h.categories.map((hc) => hc.eventCategory.category.name).sort(byName((n) => n)),
        pilotCount,
        status: pilotCount > 0 ? ('GRID_PENDING' as const) : ('WAITING' as const),
      };
    }),
    registrationsByCategory: categories
      .map((c) => ({ eventCategoryId: c.id, categoryName: c.category.name, count: activeBy.get(c.id) ?? 0 }))
      .sort(byName((c) => c.categoryName)),
  };
}
