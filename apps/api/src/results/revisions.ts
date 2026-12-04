import type { PrismaClient } from '@mxpro/db';
import type { OfficialRevisionDto } from '@mxpro/shared';

/** Revisões oficiais de um evento, por "categoria|dia", em ordem crescente de revisão. */
export async function loadRevisions(db: PrismaClient, eventId: string, filter: { eventCategoryId?: string; day?: string } = {}) {
  const rows = await db.officialResult.findMany({
    where: { eventId, ...filter },
    orderBy: { revision: 'asc' },
    select: {
      id: true,
      eventCategoryId: true,
      day: true,
      revision: true,
      officializedAt: true,
      officializedBy: { select: { name: true } },
      reopenedAt: true,
      reopenedBy: { select: { name: true } },
      reopenReason: true,
    },
  });
  const byKey = new Map<string, OfficialRevisionDto[]>();
  for (const r of rows) {
    const key = `${r.eventCategoryId}|${r.day}`;
    const dto: OfficialRevisionDto = {
      id: r.id,
      revision: r.revision,
      officializedAt: r.officializedAt.getTime(),
      officializedBy: r.officializedBy.name,
      reopenedAt: r.reopenedAt?.getTime() ?? null,
      reopenedBy: r.reopenedBy?.name ?? null,
      reopenReason: r.reopenReason,
    };
    byKey.set(key, [...(byKey.get(key) ?? []), dto]);
  }
  return byKey;
}
