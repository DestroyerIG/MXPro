import { describe, expect, it } from 'vitest';
import { pairScreenSchema, updateScreenSchema } from './screens.js';

const EVENT = '019a8f00-0000-7000-8000-000000000102';
const CATEGORY = '019a8f00-0000-7000-8000-000000000301';

describe('pairScreenSchema', () => {
  it('aceita código de 4 números (com espaços em volta) e categoria nula = todas', () => {
    expect(pairScreenSchema.parse({ code: ' 0482 ', name: ' TV da largada ', eventId: EVENT, categoryId: null })).toEqual({
      code: '0482',
      name: 'TV da largada',
      eventId: EVENT,
      categoryId: null,
    });
  });

  it.each(['482', '48271', '48a7', ''])('recusa o código %j', (code) => {
    const result = pairScreenSchema.safeParse({ code, name: 'TV', eventId: EVENT, categoryId: CATEGORY });
    expect(result.error?.issues.map((i) => i.message)).toEqual(['Digite os 4 números que aparecem na TV.']);
  });

  it('nome vazio ou longo demais e evento faltando: mensagens em português', () => {
    const result = pairScreenSchema.safeParse({ code: '1234', name: ' ', categoryId: null });
    expect(result.error?.issues.map((i) => [i.path[0], i.message])).toEqual([
      ['name', 'Dê um nome para a TV (ex.: TV da largada).'],
      ['eventId', 'Escolha o evento.'],
    ]);
    expect(updateScreenSchema.safeParse({ name: 'x'.repeat(41), eventId: EVENT, categoryId: null }).error?.issues[0]?.message).toBe(
      'Use no máximo 40 caracteres.',
    );
  });
});
