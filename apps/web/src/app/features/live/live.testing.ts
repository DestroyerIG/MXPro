import type { LiveDayDto, LiveEventDto, LiveHeatDto, LiveRowDto } from '@mxpro/shared';

/**
 * Apoio aos testes do ao vivo. Só usado em arquivos .spec.ts.
 *
 * `EventSource` de mentira: o teste decide quando a conexão abre, cai ou recebe mensagem. Instale com
 * `vi.stubGlobal('EventSource', FakeEventSource)`, porque o `LiveFeed` usa o construtor global do navegador.
 */
export class FakeEventSource {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSED = 2;
  static instances: FakeEventSource[] = [];

  readyState = FakeEventSource.CONNECTING;
  onopen: ((e: Event) => void) | null = null;
  onerror: ((e: Event) => void) | null = null;
  private readonly listeners = new Map<string, ((e: MessageEvent<string>) => void)[]>();

  constructor(readonly url: string) {
    FakeEventSource.instances.push(this);
  }
  addEventListener(type: string, fn: (e: MessageEvent<string>) => void): void {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), fn]);
  }
  close(): void {
    this.readyState = FakeEventSource.CLOSED;
  }

  // --- comandos do teste ---
  open(): void {
    this.readyState = FakeEventSource.OPEN;
    this.onopen?.(new Event('open'));
  }
  /** Queda. `closed: true` imita uma resposta que o navegador não reconecta (ex.: 503). */
  fail({ closed = false } = {}): void {
    this.readyState = closed ? FakeEventSource.CLOSED : FakeEventSource.CONNECTING;
    this.onerror?.(new Event('error'));
  }
  /**
   * `event: error` mandado pelo servidor. No navegador, uma mensagem SSE com esse nome dispara um evento
   * "error" (um `MessageEvent`, com `data`), então chega ao `onerror` como uma queda; a conexão segue aberta.
   */
  serverError(data: unknown): void {
    const e = new MessageEvent('error', { data: JSON.stringify(data) });
    this.onerror?.(e);
    for (const fn of this.listeners.get('error') ?? []) fn(e);
  }
  emit(type: string, data: unknown): void {
    for (const fn of this.listeners.get(type) ?? []) fn(new MessageEvent(type, { data: JSON.stringify(data) }));
  }
}

export const TEST_EVENT_ID = 'ev1';

/** Geral do Enduro: 1º com os dois tempos, 2º sem o tempo da ES2 (não completou). */
export function enduroDay(overrides: Partial<LiveDayDto> = {}): LiveDayDto {
  return {
    categoryId: 'end',
    day: '2026-12-05',
    heatIds: [],
    provisional: true,
    official: null,
    specials: ['ES1', 'ES2'],
    rows: [
      {
        position: 1,
        raceNumber: '7',
        displayName: 'Ana Souza',
        team: null,
        totalPoints: 25,
        heats: [],
        enduro: { specials: [60_000, 61_500], chPenaltyMs: 0, totalMs: 121_500, gapMs: null, status: 'FINISHED' },
      },
      {
        position: 2,
        raceNumber: '9',
        displayName: 'Bia Lima',
        team: null,
        totalPoints: 22,
        heats: [],
        enduro: { specials: [62_000, 64_000], chPenaltyMs: 30_000, totalMs: 156_000, gapMs: 34_500, status: 'FINISHED' },
      },
      {
        position: null,
        raceNumber: '11',
        displayName: 'Caio Reis',
        team: null,
        totalPoints: 0,
        heats: [],
        enduro: { specials: [63_000, null], chPenaltyMs: 0, totalMs: null, gapMs: null, status: 'INCOMPLETE' },
      },
    ],
    ...overrides,
  };
}

export function liveEvent(onAirHeatId: string | null = 'h1', overrides: Partial<LiveEventDto> = {}): LiveEventDto {
  return {
    id: TEST_EVENT_ID,
    name: 'Copa Verão de Motocross – Etapa 2',
    venue: 'Pista Exemplo',
    city: 'Cidade',
    state: 'SP',
    timeZone: 'America/Sao_Paulo',
    startDate: '2026-12-05',
    endDate: '2026-12-05',
    categories: [{ id: 'mx2', name: 'MX2', modality: 'MOTOCROSS' }],
    heats: [],
    days: ['2026-12-05'],
    onAirHeatId,
    sponsors: [],
    boardAlternatesEnduro: false,
    officials: [],
    ...overrides,
  };
}

export function liveRow(raceNumber: string, position: number | null): LiveRowDto {
  return {
    position,
    raceNumber,
    displayName: `Piloto ${raceNumber}`,
    team: null,
    laps: 3,
    bestLapMs: 72_431,
    lastLapMs: 73_000,
    totalTimeMs: 219_000,
    gap: position === 1 ? { type: 'LEADER' } : { type: 'TIME', ms: 1_200 },
    status: 'CLASSIFIED',
    penaltyMs: 0,
  };
}

export function liveHeat(
  id: string,
  version: number,
  { leaderLaps = 3, rows = [liveRow('27', 1)], finished = false } = {},
): LiveHeatDto {
  return {
    heat: {
      id,
      eventId: TEST_EVENT_ID,
      name: 'Bateria 1',
      status: finished ? 'FINISHED' : 'IN_PROGRESS',
      scheduledAt: null,
      startedAt: 1,
      finished,
      flagAt: null,
      day: '2026-12-05',
    },
    categories: [{ categoryId: 'mx2', categoryName: 'MX2', leaderLaps, totalLaps: 10, rows, unavailable: false, official: null }],
    updatedAt: 1,
    version,
  };
}
