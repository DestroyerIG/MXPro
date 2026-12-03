import type { CategoryDaySummaryDto, OfficialRevisionDto } from '@mxpro/shared';

/** Resumos fictícios de categoria por dia para os testes das telas de resultados. */
export function summaryDto(patch: Partial<CategoryDaySummaryDto> = {}): CategoryDaySummaryDto {
  return {
    eventCategoryId: '019a8f00-0000-7000-8000-0000000002a1',
    categoryId: '019a8f00-0000-7000-8000-0000000001a1',
    categoryName: 'MX1',
    day: '2099-03-13',
    state: 'PENDING',
    heatsFinished: 1,
    heatsTotal: 2,
    unresolvedCount: 0,
    current: null,
    lateEventCount: 0,
    heatsChanged: false,
    ...patch,
  };
}

export function revisionDto(patch: Partial<OfficialRevisionDto> = {}): OfficialRevisionDto {
  return {
    id: '019a8f00-0000-7000-8000-0000000003a1',
    revision: 1,
    officializedAt: Date.UTC(2099, 2, 13, 20, 0, 0),
    officializedBy: 'Marina Duarte',
    reopenedAt: null,
    reopenedBy: null,
    reopenReason: null,
    ...patch,
  };
}
