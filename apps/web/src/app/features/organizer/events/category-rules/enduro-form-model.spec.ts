import { ENDURO_TEMPLATE, type EnduroConfigV1 } from '@mxpro/rules-engine';
import {
  chIssues,
  minutesToHm,
  msToMinSec,
  parseHm,
  parseMinSec,
  restoredEnduroModel,
  toEnduroConfig,
  toEnduroFormModel,
  withMovedControl,
  withNewControl,
  withoutControl,
} from './enduro-form-model';

const WITH_CH: EnduroConfigV1 = {
  ...structuredClone(ENDURO_TEMPLATE),
  controls: [
    { key: 'ch_aaaaaaa1', name: 'CH1', idealOffsetMinutes: 75 },
    { key: 'ch_aaaaaaa2', name: 'CH2', idealOffsetMinutes: 180 },
  ],
  chPenalty: { latePerMinuteMs: 45_000, earlyPerMinuteMs: 90_000, toleranceMinutes: 2, maxLateMinutes: 30 },
};

describe('CH: leitura e escrita dos textos', () => {
  it('h:mm vira minutos inteiros e volta', () => {
    expect(parseHm('1:15')).toBe(75);
    expect(parseHm('01:15')).toBe(75);
    expect(parseHm('24:00')).toBe(1440);
    expect(parseHm('1:75')).toBeNull();
    expect(parseHm('90')).toBeNull();
    expect(parseHm('1h30')).toBeNull();
    expect(minutesToHm(75)).toBe('1:15');
    expect(minutesToHm(0)).toBe('0:00');
  });

  it('m:ss vira ms inteiros e volta', () => {
    expect(parseMinSec('0:30')).toBe(30_000);
    expect(parseMinSec('1:30')).toBe(90_000);
    expect(parseMinSec('0:75')).toBeNull();
    expect(parseMinSec('30')).toBeNull();
    expect(msToMinSec(45_000)).toBe('0:45');
    expect(msToMinSec(600_000)).toBe('10:00');
  });
});

describe('CH: ida e volta pelo formulário', () => {
  it('controls e chPenalty voltam idênticos', () => {
    expect(toEnduroConfig(toEnduroFormModel(WITH_CH))).toEqual(WITH_CH);
  });

  it('"Sem limite" (null) volta como null e um limite volta como número', () => {
    const noLimit = { ...WITH_CH, chPenalty: { ...WITH_CH.chPenalty, maxLateMinutes: null } };
    const model = toEnduroFormModel(noLimit);
    expect(model.chNoMaxLate).toBe(true);
    expect(toEnduroConfig(model)?.chPenalty.maxLateMinutes).toBeNull();
    expect(toEnduroConfig({ ...model, chNoMaxLate: false, chMaxLate: '45' })?.chPenalty.maxLateMinutes).toBe(45);
  });

  it('config sem CH (modelo pronto) continua igual', () => {
    expect(toEnduroConfig(toEnduroFormModel(ENDURO_TEMPLATE))).toEqual(ENDURO_TEMPLATE);
  });

  it('texto mal digitado devolve null', () => {
    const model = toEnduroFormModel(WITH_CH);
    expect(toEnduroConfig({ ...model, controls: [{ ...model.controls[0]!, ideal: '1h' }] })).toBeNull();
    expect(toEnduroConfig({ ...model, chLate: '30' })).toBeNull();
  });
});

describe('CH: lista', () => {
  it('adiciona com key ch_, nome livre e tempo 1 h depois do último; remove e move', () => {
    const base = toEnduroFormModel(WITH_CH);
    const added = withNewControl(base);
    expect(added.controls).toHaveLength(3);
    expect(added.controls[2]!.key).toMatch(/^ch_[a-z0-9]{8}$/);
    expect(added.controls[2]!.name).toBe('CH3');
    expect(added.controls[2]!.ideal).toBe('4:00');
    expect(withoutControl(added, 0).controls.map((c) => c.name)).toEqual(['CH2', 'CH3']);
    const moved = withMovedControl(base, 1, -1);
    expect(moved.controls.map((c) => c.key)).toEqual(['ch_aaaaaaa2', 'ch_aaaaaaa1']);
    expect(withNewControl(withoutControl(withoutControl(base, 1), 0)).controls[0]!.ideal).toBe('1:00');
  });
});

describe('CH: validação (schema do motor)', () => {
  it('config válida não tem erros', () => {
    expect(chIssues(toEnduroFormModel(WITH_CH))).toEqual({ controls: [{}, {}] });
  });

  it('tempo fora de ordem e nome repetido com uma especial', () => {
    const model = toEnduroFormModel(WITH_CH);
    const unordered = { ...model, controls: [{ ...model.controls[0]!, ideal: '3:00' }, { ...model.controls[1]!, ideal: '1:00' }] };
    expect(chIssues(unordered).list).toBe('Os tempos ideais dos CH precisam estar em ordem crescente.');
    const clash = { ...model, controls: [{ ...model.controls[0]!, name: 'es1' }, model.controls[1]!] };
    expect(chIssues(clash).list).toBe('Os nomes das especiais e dos CH devem ser diferentes.');
  });

  it('limites e formato por campo', () => {
    const model = toEnduroFormModel(WITH_CH);
    expect(chIssues({ ...model, chTolerance: '61' }).tolerance).toBe('Use no máximo 60 minutos de tolerância.');
    expect(chIssues({ ...model, chLate: '11:00' }).late).toBe('Use no máximo 10 minutos por minuto de atraso.');
    expect(chIssues({ ...model, chMaxLate: '0' }).maxLate).toBe('O atraso máximo precisa ser de pelo menos 1 minuto.');
    expect(chIssues({ ...model, chEarly: 'x' }).early).toBe('Use minutos:segundos, ex.: 0:30.');
    expect(chIssues({ ...model, controls: [{ ...model.controls[0]!, ideal: '25:00' }, model.controls[1]!] }).controls[0]!.ideal).toBe(
      'Use no máximo 24 horas no tempo ideal do CH.',
    );
    expect(chIssues({ ...model, chNoMaxLate: true, chMaxLate: '' }).maxLate).toBeUndefined();
  });
});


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

describe('restoredEnduroModel com CH', () => {
  it('mantém controls e chPenalty exatamente como estão, mas restaura especiais e pontos', () => {
    const current = { ...toEnduroFormModel(WITH_CH), points: ['1'], reason: 'ajuste' };
    const restored = restoredEnduroModel(current, ENDURO_TEMPLATE);
    expect(restored.controls).toEqual(current.controls);
    expect(restored.points).toEqual(ENDURO_TEMPLATE.points.map(String));
    expect(restored.reason).toBe('ajuste');
    const config = toEnduroConfig(restored)!;
    expect(config.controls).toEqual(WITH_CH.controls);
    expect(config.chPenalty).toEqual(WITH_CH.chPenalty);
  });

  it('mantém também o "Sem limite"', () => {
    const noLimit = { ...WITH_CH, chPenalty: { ...WITH_CH.chPenalty, maxLateMinutes: null } };
    const restored = restoredEnduroModel(toEnduroFormModel(noLimit), ENDURO_TEMPLATE);
    expect(toEnduroConfig(restored)!.chPenalty).toEqual(noLimit.chPenalty);
  });
});
