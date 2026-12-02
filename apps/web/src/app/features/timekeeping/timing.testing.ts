import { MOTOCROSS_TEMPLATE } from '@mxpro/rules-engine';
import type { HeatPackDto } from '@mxpro/shared';
import { TEST_USERS } from '../../core/auth/session.testing';
import type { LocalTimingEvent } from './storage/timing-db';

/** Fixtures dos testes da cronometragem (só usado em .spec.ts). Dados fictícios do escopo (PDF, p. 6). */
export const TEST_HEAT_ID = '019a1000-0000-7000-8000-000000000001';
export const TEST_CATEGORY_ID = '019a1000-0000-7000-8000-0000000000c1';
export const TEST_CONFIG_VERSION_ID = '019a1000-0000-7000-8000-0000000000d1';
export const TEST_DEVICE_ID = 'tablet-pista-1';

const PILOTS: [string, string][] = [
  ['27', 'Rafael Menezes'],
  ['14', 'Bruno Tavares'],
  ['88', 'Lucas Andrade'],
  ['05', 'Gabriela Nunes'],
  ['63', 'Thiago Moura'],
  ['31', 'Diego Fontes'],
  ['72', 'Marcos Veloso'],
  ['19', 'Henrique Leal'],
];

export const regId = (raceNumber: string) => `019a1000-0000-7000-8000-00000000${raceNumber.padStart(4, '0')}`;

export function buildTestPack(overrides: Partial<HeatPackDto['categories'][number]['config']> = {}): HeatPackDto {
  return {
    heat: {
      id: TEST_HEAT_ID,
      name: 'Bateria 1',
      eventId: '019a1000-0000-7000-8000-0000000000e1',
      eventName: 'Copa Verão de Motocross',
      scheduledAt: null,
      status: 'SCHEDULED',
      categoryNames: ['MX2'],
      gridReady: true,
      timeZone: 'America/Sao_Paulo',
    },
    entries: PILOTS.map(([raceNumber, pilotName]) => ({
      registrationId: regId(raceNumber),
      raceNumber,
      pilotName,
      categoryId: TEST_CATEGORY_ID,
      eventCategoryId: TEST_CATEGORY_ID,
    })),
    categories: [
      {
        eventCategoryId: TEST_CATEGORY_ID,
        name: 'MX2',
        configVersionId: TEST_CONFIG_VERSION_ID,
        config: { ...MOTOCROSS_TEMPLATE, ...overrides },
      },
    ],
    serverNow: Date.now(),
  };
}

let seq = 0;
export function localEvent(over: Partial<LocalTimingEvent> = {}): LocalTimingEvent {
  seq += 1;
  return {
    id: `019a2000-0000-7000-8000-${String(seq).padStart(12, '0')}`,
    heatId: TEST_HEAT_ID,
    registrationId: null,
    type: 'LAP_PASS',
    deviceTimestamp: 1_000_000 + seq,
    source: 'MANUAL',
    deviceId: TEST_DEVICE_ID,
    createdById: TEST_USERS.TIMEKEEPER.id,
    payload: {},
    syncState: 'PENDING',
    origin: 'LOCAL',
    ...over,
  };
}
