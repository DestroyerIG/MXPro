import { ENDURO_TEMPLATE } from '@mxpro/rules-engine';
import { restoredEnduroModel, toEnduroFormModel } from './enduro-form-model';

describe('restoredEnduroModel', () => {
  it('nunca repete key: lista menor que o modelo com key do modelo fora de posição', () => {
    const current = {
      ...toEnduroFormModel(ENDURO_TEMPLATE),
      specials: [
        { key: 'es_tmpl0003', name: 'A' },
        { key: 'es_tmpl0001', name: 'B' },
      ],
    };
    const restored = restoredEnduroModel(current, ENDURO_TEMPLATE);
    const keys = restored.specials.map((s) => s.key);
    expect(new Set(keys).size).toBe(3);
    expect(keys.slice(0, 2)).toEqual(['es_tmpl0003', 'es_tmpl0001']);
    expect(keys[2]).toMatch(/^es_[a-z0-9]{8}$/);
    expect(restored.specials.map((s) => s.name)).toEqual(['ES1', 'ES2', 'ES3']);
  });
});
