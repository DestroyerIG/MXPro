/** Endereços da área do piloto. As telas leem com `httpResource`; não há chamada que altere dados aqui. */
export const PILOT_SUMMARY_URL = '/api/me/pilot/summary';
export const PILOT_HISTORY_URL = '/api/me/pilot/history';
export const pilotStandingsUrl = (championshipId: string, categoryId: string) =>
  `/api/me/championships/${championshipId}/standings?categoryId=${encodeURIComponent(categoryId)}`;
