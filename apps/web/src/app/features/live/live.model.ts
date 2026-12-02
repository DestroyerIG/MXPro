import type { LiveRowDto } from '@mxpro/shared';

/**
 * A classificação chega PRONTA do servidor (motor de regras, docs/arquitetura.md §5.4): o front só exibe.
 * Os contratos (`LiveHeatDto`, `LiveRowDto`…) ficam em `packages/shared/src/live.ts`, importados com
 * `import type` para o bundle do ao vivo não levar o Zod.
 */
export interface LiveRowView extends LiveRowDto {
  /** Subiu de posição na última atualização (a linha pisca rapidamente). */
  movedUp: boolean;
}

/**
 * Marca quem subiu de posição entre duas classificações da mesma categoria (comparando pelo nº de largada).
 * Quem não tinha posição antes ou não tem agora (DSQ/NC/DNS), ou acabou de aparecer, não "subiu".
 */
export function withMovement(prev: readonly LiveRowDto[] | null, next: readonly LiveRowDto[]): LiveRowView[] {
  const before = new Map((prev ?? []).map((r) => [r.raceNumber, r.position]));
  return next.map((r) => {
    const was = before.get(r.raceNumber);
    return { ...r, movedUp: was !== undefined && was !== null && r.position !== null && r.position < was };
  });
}
