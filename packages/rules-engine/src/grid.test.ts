import { describe, expect, it } from 'vitest';
import { buildGrid, type GridEntry } from './grid.js';

const entries: GridEntry[] = ['r-27', 'r-14', 'r-88', 'r-05', 'r-63', 'r-31', 'r-72', 'r-19'].map((registrationId, i) => ({
  registrationId,
  registeredAtMs: 1_000 * (10 - i), // o último da lista se inscreveu primeiro
}));

describe('grid por ordem de inscrição', () => {
  it('quem se inscreveu primeiro larga na frente', () => {
    expect(buildGrid('GRID_REGISTRATION_ORDER', entries, 0)).toEqual(['r-19', 'r-72', 'r-31', 'r-63', 'r-05', 'r-88', 'r-14', 'r-27']);
  });

  it('mesmo instante: desempate estável pelo id', () => {
    const tie = [{ registrationId: 'b', registeredAtMs: 5 }, { registrationId: 'a', registeredAtMs: 5 }];
    expect(buildGrid('GRID_REGISTRATION_ORDER', tie, 0)).toEqual(['a', 'b']);
  });
});

describe('grid por sorteio', () => {
  it('mesma semente = mesmo grid (reproduzível para auditoria), mesmo com os inscritos em outra ordem', () => {
    const a = buildGrid('GRID_DRAW', entries, 123_456);
    const b = buildGrid('GRID_DRAW', [...entries].reverse(), 123_456);
    expect(a).toEqual(b);
  });

  it('é uma permutação: todos entram, ninguém repete', () => {
    const grid = buildGrid('GRID_DRAW', entries, 42);
    expect([...grid].sort()).toEqual(entries.map((e) => e.registrationId).sort());
  });

  it('sementes diferentes dão ordens diferentes (e não a ordem original)', () => {
    const grids = new Set([1, 2, 3, 4, 5].map((s) => buildGrid('GRID_DRAW', entries, s).join(',')));
    expect(grids.size).toBeGreaterThan(1);
    expect(grids.has([...entries].map((e) => e.registrationId).sort().join(','))).toBe(false);
  });

  it('sorteio justo: em muitas sementes, cada piloto larga na posição 1 com frequência parecida', () => {
    const first = new Map<string, number>();
    const runs = 8_000;
    for (let s = 0; s < runs; s++) {
      const id = buildGrid('GRID_DRAW', entries, s * 2_654_435_761 >>> 0)[0]!;
      first.set(id, (first.get(id) ?? 0) + 1);
    }
    const expected = runs / entries.length; // 1000
    for (const count of first.values()) expect(Math.abs(count - expected)).toBeLessThan(expected * 0.15);
    expect(first.size).toBe(entries.length);
  });

  it('casos de borda: nenhum ou um inscrito; semente inválida é recusada', () => {
    expect(buildGrid('GRID_DRAW', [], 1)).toEqual([]);
    expect(buildGrid('GRID_DRAW', [entries[0]!], 1)).toEqual(['r-27']);
    expect(() => buildGrid('GRID_DRAW', entries, -1)).toThrow(/Semente/);
    expect(() => buildGrid('GRID_DRAW', entries, 1.5)).toThrow(/Semente/);
  });
});
