import type { StartType } from '@mxpro/rules-engine';
import type { HeatStatus } from './events-defaults.js';
import type { InspectionStatus } from './registrations-defaults.js';

/** Grid de largada de uma bateria (passo 6.7). Só tipos, sem Zod. */

export interface GridPilotDto {
  registrationId: string;
  raceNumber: string;
  pilotName: string;
  categoryName: string;
  /** Vistoria é conferida na largada: no grid, quem não foi aprovado aparece sinalizado. */
  inspectionStatus: InspectionStatus;
}

export interface GridPositionDto extends GridPilotDto {
  position: number;
  /** false = a inscrição deixou de estar confirmada depois do grid (cancelada, estornada…). */
  active: boolean;
}

/** Resposta de GET/POST /api/events/:id/heats/:heatId/grid. */
export interface HeatGridDto {
  heat: { id: string; name: string; scheduledAt: string | null; status: HeatStatus; categoryNames: string[] };
  eventName: string;
  timeZone: string;
  /** Regra de largada das categorias da bateria (null se não der para gerar; ver `methodProblem`). */
  method: StartType | null;
  /** Por que o grid não pode ser gerado agora (regras diferentes entre categorias, modalidade sem regras…). */
  methodProblem: string | null;
  /** Grid atual (null = ainda não gerado). */
  generated: { method: StartType; generatedAt: string; generatedBy: { id: string; name: string } | null; seed: number | null } | null;
  positions: GridPositionDto[];
  /** Pagos que não estão no grid (pagaram depois de gerado): gere de novo para incluí-los. */
  missing: GridPilotDto[];
  /** Grid existe, mas não bate com os pagos de agora (faltam pilotos ou há inscrição que saiu). */
  stale: boolean;
  /** Inscritos pagos agora (quem entraria num grid gerado neste momento). */
  paidCount: number;
  /** Bateria ainda não largou e o evento não está encerrado/cancelado. */
  canGenerate: boolean;
}
