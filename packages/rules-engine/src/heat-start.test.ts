import { describe, expect, it } from 'vitest';
import { type TimingEventInput } from './heat-result.js';
import { heatStart } from './heat-start.js';

const START = 1_800_000_000_000;
const at = (seconds: number) => START + seconds * 1000;
const start = (id: string, seconds: number): TimingEventInput => ({ id, type: 'HEAT_START', registrationId: null, deviceTimestamp: at(seconds) });
const undo = (target: string, seconds: number): TimingEventInput => ({
  id: `u-${target}`,
  type: 'UNDO',
  registrationId: null,
  deviceTimestamp: at(seconds),
  payload: { undoneEventId: target },
});

describe('heatStart', () => {
  it('nenhuma largada → null', () => {
    expect(heatStart([])).toBeNull();
  });

  it('uma largada → startedAt = at(0), extraStartEventIds = []', () => {
    expect(heatStart([start('s1', 0)])).toEqual({ startedAt: at(0), startEventId: 's1', extraStartEventIds: [] });
  });

  it('duas largadas de aparelhos diferentes → vale a mais cedo; a outra em extraStartEventIds', () => {
    expect(heatStart([start('s2', 1.5), start('s1', 0)])).toEqual({ startedAt: at(0), startEventId: 's1', extraStartEventIds: ['s2'] });
  });

  it('largada desfeita (UNDO) não vale → próxima não desfeita assume', () => {
    const result = heatStart([start('s1', 0), start('s2', 2), undo('s1', 3)]);
    expect(result).toEqual({ startedAt: at(2), startEventId: 's2', extraStartEventIds: [] });
  });

  it('empate de horário → menor id vence', () => {
    expect(heatStart([start('b', 0), start('a', 0)])).toEqual({ startedAt: at(0), startEventId: 'a', extraStartEventIds: ['b'] });
  });

  it('mesmo id duas vezes conta uma', () => {
    expect(heatStart([start('s1', 0), start('s1', 0)])).toEqual({ startedAt: at(0), startEventId: 's1', extraStartEventIds: [] });
  });
});
