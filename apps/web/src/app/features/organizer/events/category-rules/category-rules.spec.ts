import { HttpTestingController } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { ENDURO_TEMPLATE, type EnduroConfigV1, MOTOCROSS_TEMPLATE } from '@mxpro/rules-engine';
import type { EventCategoryDto, EventCategoryRulesDto, Role } from '@mxpro/shared';
import { provideTestHttp, signInAs } from '../../../../core/auth/session.testing';
import { EVENTS_URL, eventCategoriesUrl, rulesUrl } from '../events-api';
import { eventDto, settle } from '../events.testing';
import { CategoryRules } from './category-rules';

const EVENT_ID = '019a8f00-0000-7000-8000-000000000102';
const MX1: EventCategoryDto = {
  id: 'ec-mx1', eventId: EVENT_ID, category: { id: 'c-mx1', name: 'MX1' }, modality: 'MOTOCROSS',
  entryFeeCents: 15000, maxEntries: 40, heatCount: 2,
};
const XC: EventCategoryDto = {
  id: 'ec-xc', eventId: EVENT_ID, category: { id: 'c-xc', name: 'Cross Country' }, modality: 'CROSS_COUNTRY',
  entryFeeCents: 12000, maxEntries: null, heatCount: 0,
};

const EN: EventCategoryDto = {
  id: 'ec-en', eventId: EVENT_ID, category: { id: 'c-en', name: 'Enduro Pro' }, modality: 'ENDURO',
  entryFeeCents: 20000, maxEntries: null, heatCount: 0,
};

function enduroDto(patch: Partial<EventCategoryRulesDto> = {}): EventCategoryRulesDto {
  return rulesDto({ eventCategoryId: EN.id, config: structuredClone(ENDURO_TEMPLATE), ...patch });
}

function rulesDto(patch: Partial<EventCategoryRulesDto> = {}): EventCategoryRulesDto {
  return {
    eventCategoryId: MX1.id, supported: true, config: structuredClone(MOTOCROSS_TEMPLATE), saved: false, frozen: false,
    current: null, history: [], ...patch,
  };
}
const V1 = { version: 1, createdAt: '2026-11-21T13:00:00.000Z', updatedAt: '2026-11-21T13:00:00.000Z', createdBy: { id: 'u1', name: 'Marina Duarte' }, reason: null };

describe('CategoryRules (regras da prova da categoria)', () => {
  let http: HttpTestingController;
  let el: HTMLElement;

  async function setup(rules: EventCategoryRulesDto, { role = 'ORGANIZER' as Role, category = MX1 } = {}) {
    TestBed.configureTestingModule({ providers: [provideRouter([]), provideTestHttp()] });
    http = TestBed.inject(HttpTestingController);
    await signInAs(role);
    const fixture = TestBed.createComponent(CategoryRules);
    fixture.componentRef.setInput('id', EVENT_ID);
    fixture.componentRef.setInput('eventCategoryId', category.id);
    fixture.detectChanges();
    await settle();
    http.expectOne(`${EVENTS_URL}/${EVENT_ID}`).flush(eventDto());
    http.expectOne(eventCategoriesUrl(EVENT_ID)).flush({ categories: [MX1, XC, EN] });
    http.expectOne(rulesUrl(EVENT_ID, category.id)).flush(rules);
    await settle();
    await fixture.whenStable();
    el = fixture.nativeElement as HTMLElement;
    return fixture;
  }

  const input = (label: string) => {
    const field = [...el.querySelectorAll('ui-form-field')].find((f) => f.querySelector('label')?.textContent?.trim().startsWith(label));
    return field!.querySelector('input, select, textarea') as HTMLInputElement;
  };
  const type = (target: HTMLInputElement, value: string) => {
    target.value = value;
    target.dispatchEvent(new Event('input'));
  };
  const button = (text: string) => [...el.querySelectorAll('button')].find((b) => b.textContent?.trim() === text)!;

  it('modelo pronto: mostra os valores do PDF e avisa que ainda não foi salvo', async () => {
    await setup(rulesDto());
    expect(el.querySelector('h1')?.textContent).toContain('Regras da prova - MX1');
    expect(el.textContent).toContain('Modelo pronto, ainda não salvo');
    expect(input('Duração').value).toBe('20');
    expect(input('Volta mínima').value).toBe('0:45.000');
    expect(input('Penalidade').value).toBe('10');
    const points = [...el.querySelectorAll<HTMLInputElement>('ol input')].map((i) => i.value);
    expect(points.slice(0, 6)).toEqual(['25', '22', '20', '18', '16', '15']);
  });

  it('salva convertendo os textos para milissegundos', async () => {
    const fixture = await setup(rulesDto());
    type(input('Volta mínima'), '0:50');
    type(input('Penalidade'), '2,5');
    button('Remover última').click();
    fixture.detectChanges();
    button('Salvar regras').click();
    await settle();
    const req = http.expectOne(rulesUrl(EVENT_ID, MX1.id));
    expect(req.request.method).toBe('PUT');
    expect(req.request.body.config).toMatchObject({ minLapMs: 50_000, defaultPenaltyMs: 2_500 });
    expect(req.request.body.config.points).toHaveLength(19);
    expect(req.request.body.reason).toBeUndefined();
    req.flush(rulesDto({ saved: true, config: req.request.body.config, current: V1, history: [V1] }));
    await settle();
    await fixture.whenStable();
    expect(el.textContent).toContain('Versão 1, salva');
  });

  it('valor inválido não chega na API', async () => {
    const fixture = await setup(rulesDto());
    type(input('Volta mínima'), 'rápido');
    const firstPoint = el.querySelector<HTMLInputElement>('ol input')!;
    type(firstPoint, '10'); // 1º valendo menos que o 2º
    fixture.detectChanges();
    button('Salvar regras').click();
    await settle();
    await fixture.whenStable();
    http.expectNone(rulesUrl(EVENT_ID, MX1.id));
    expect(el.textContent).toContain('Use minutos:segundos.milésimos');
    expect(el.textContent).toContain('Cada posição deve valer o mesmo ou menos que a anterior.');
  });

  it('congelada: pede o motivo e o envia junto', async () => {
    const fixture = await setup(rulesDto({ saved: true, frozen: true, current: V1, history: [V1] }));
    expect(el.textContent).toContain('Congelada na largada');
    button('Salvar regras').click();
    await settle();
    await fixture.whenStable();
    http.expectNone(rulesUrl(EVENT_ID, MX1.id));
    expect(el.textContent).toContain('informe o motivo da mudança');
    type(input('Motivo'), 'Pista encurtada pela chuva');
    fixture.detectChanges();
    button('Salvar regras').click();
    await settle();
    expect(http.expectOne(rulesUrl(EVENT_ID, MX1.id)).request.body.reason).toBe('Pista encurtada pela chuva');
  });

  it('erro da API aparece no campo e some quando o valor muda', async () => {
    const fixture = await setup(rulesDto());
    button('Salvar regras').click();
    await settle();
    http
      .expectOne(rulesUrl(EVENT_ID, MX1.id))
      .flush({ code: 'VALIDATION', message: 'Confira os campos.', details: [{ field: 'minLapMs', message: 'Volta mínima recusada.' }] }, { status: 400, statusText: 'Bad Request' });
    await settle();
    await fixture.whenStable();
    expect(el.textContent).toContain('Volta mínima recusada.');
    type(input('Volta mínima'), '0:40');
    await fixture.whenStable();
    expect(el.textContent).not.toContain('Volta mínima recusada.');
  });

  it('secretaria só consulta: campos desabilitados e sem botão de salvar', async () => {
    await setup(rulesDto({ saved: true, current: V1, history: [V1] }), { role: 'SECRETARY' });
    expect(input('Duração').disabled).toBe(true);
    expect([...el.querySelectorAll<HTMLInputElement>('ol input')].every((i) => i.disabled)).toBe(true);
    expect(button('Salvar regras')).toBeUndefined();
    expect(el.textContent).toContain('Só o organizador altera');
  });

  it('modalidade sem regras no motor: aviso, sem formulário', async () => {
    await setup(rulesDto({ eventCategoryId: XC.id, supported: false, config: null }), { category: XC });
    expect(el.textContent).toContain('As regras de Cross Country ainda não estão disponíveis');
    expect(el.querySelector('form')).toBeNull();
  });

  describe('categoria Enduro', () => {
    const specialNames = () => [...el.querySelectorAll<HTMLInputElement>('ol ui-form-field input')].map((i) => i.value);

    it('mostra as especiais e o desempate; esconde baterias, volta mínima e largada', async () => {
      await setup(enduroDto(), { category: EN });
      expect(el.textContent).toContain('Regras da prova - Enduro');
      expect(specialNames()).toEqual(['ES1', 'ES2', 'ES3']);
      expect(input('Desempate').value).toBe('BEST_SPECIAL');
      expect(el.textContent).not.toContain('Nº de baterias');
      expect(el.textContent).not.toContain('Volta mínima');
      expect(el.textContent).not.toContain('Largada');
    });

    it('remover a ES2 e salvar envia a config sem ela, mantendo as keys das outras', async () => {
      const fixture = await setup(enduroDto(), { category: EN });
      [...el.querySelectorAll('button')].find((b) => b.getAttribute('aria-label') === 'Remover ES2')!.click();
      fixture.detectChanges();
      button('Salvar regras')!.click();
      await settle();
      const req = http.expectOne(rulesUrl(EVENT_ID, EN.id));
      expect(req.request.body.config.modality).toBe('ENDURO');
      expect(req.request.body.config.specials).toEqual([
        { key: 'es_tmpl0001', name: 'ES1' },
        { key: 'es_tmpl0003', name: 'ES3' },
      ]);
      req.flush(enduroDto({ saved: true, config: req.request.body.config, current: V1, history: [V1] }));
    });

    it('adicionar especial gera key nova e o nome ES<n>; subir leva a key junto', async () => {
      const fixture = await setup(enduroDto(), { category: EN });
      button('Adicionar especial')!.click();
      fixture.detectChanges();
      [...el.querySelectorAll('button')].find((b) => b.getAttribute('aria-label') === 'Subir ES4')!.click();
      fixture.detectChanges();
      expect(specialNames()).toEqual(['ES1', 'ES2', 'ES4', 'ES3']);
      button('Salvar regras')!.click();
      await settle();
      const req = http.expectOne(rulesUrl(EVENT_ID, EN.id));
      const specials = req.request.body.config.specials as { key: string; name: string }[];
      expect(specials.map((s) => s.name)).toEqual(['ES1', 'ES2', 'ES4', 'ES3']);
      expect(specials[2]!.key).toMatch(/^es_[a-z0-9]{8}$/);
      expect(specials[3]!.key).toBe('es_tmpl0003');
      req.flush(enduroDto());
    });

    it('nome repetido mostra o erro no campo e não chama a API', async () => {
      const fixture = await setup(enduroDto(), { category: EN });
      const names = [...el.querySelectorAll<HTMLInputElement>('ui-form-field input[type=text]')];
      type(names[1]!, 'es1');
      fixture.detectChanges();
      button('Salvar regras')!.click();
      await settle();
      await fixture.whenStable();
      http.expectNone(rulesUrl(EVENT_ID, EN.id));
      expect(el.textContent).toContain('Já existe uma especial com este nome.');
    });

    it('restaurar o modelo numa categoria congelada mantém as keys das especiais que ficam', async () => {
      const config = {
        ...structuredClone(ENDURO_TEMPLATE),
        specials: [
          { key: 'es_aaaaaaaa', name: 'Mata-burro' },
          { key: 'es_bbbbbbbb', name: 'Rio' },
        ],
      };
      const fixture = await setup(enduroDto({ saved: true, frozen: true, config, current: V1, history: [V1] }), { category: EN });
      button('Restaurar modelo pronto')!.click();
      fixture.detectChanges();
      expect(specialNames()).toEqual(['ES1', 'ES2', 'ES3']);
      type(input('Motivo'), 'Voltando ao padrão');
      fixture.detectChanges();
      button('Salvar regras')!.click();
      await settle();
      const req = http.expectOne(rulesUrl(EVENT_ID, EN.id));
      const keys = (req.request.body.config.specials as { key: string }[]).map((x) => x.key);
      expect(keys.slice(0, 2)).toEqual(['es_aaaaaaaa', 'es_bbbbbbbb']);
      req.flush(enduroDto());
    });

    it('congelada: pede o motivo e o envia junto', async () => {
      const fixture = await setup(enduroDto({ saved: true, frozen: true, current: V1, history: [V1] }), { category: EN });
      expect(el.textContent).toContain('Já há tempos digitados');
      button('Salvar regras')!.click();
      await settle();
      await fixture.whenStable();
      http.expectNone(rulesUrl(EVENT_ID, EN.id));
      expect(el.textContent).toContain('informe o motivo da mudança');
      type(input('Motivo'), 'Especial renomeada');
      fixture.detectChanges();
      button('Salvar regras')!.click();
      await settle();
      expect(http.expectOne(rulesUrl(EVENT_ID, EN.id)).request.body.reason).toBe('Especial renomeada');
    });

    describe('CH e penalidade', () => {
      const WITH_CH: EnduroConfigV1 = {
        ...structuredClone(ENDURO_TEMPLATE),
        controls: [
          { key: 'ch_aaaaaaa1', name: 'CH1', idealOffsetMinutes: 75 },
          { key: 'ch_aaaaaaa2', name: 'CH2', idealOffsetMinutes: 180 },
        ],
        chPenalty: { latePerMinuteMs: 45_000, earlyPerMinuteMs: 90_000, toleranceMinutes: 2, maxLateMinutes: 30 },
      };
      const byLabel = (label: string) => input(label);
      const save = async () => {
        button('Salvar regras')!.click();
        await settle();
      };

      it('mostra os CH em h:mm e a penalidade em m:ss; salvar devolve exatamente o mesmo', async () => {
        await setup(enduroDto({ config: structuredClone(WITH_CH) }), { category: EN });
        expect(byLabel('Nome do CH 1').value).toBe('CH1');
        expect(byLabel('Tempo ideal do CH 1').value).toBe('1:15');
        expect(byLabel('Tempo ideal do CH 2').value).toBe('3:00');
        expect(byLabel('Por minuto de atraso').value).toBe('0:45');
        expect(byLabel('Por minuto de adiantamento').value).toBe('1:30');
        expect(byLabel('Tolerância').value).toBe('2');
        expect(byLabel('Atraso máximo').value).toBe('30');
        await save();
        const req = http.expectOne(rulesUrl(EVENT_ID, EN.id));
        expect(req.request.body.config.controls).toEqual(WITH_CH.controls);
        expect(req.request.body.config.chPenalty).toEqual(WITH_CH.chPenalty);
        req.flush(enduroDto());
      });

      it('adicionar CH gera key ch_ e nome CH<n>; remover tira da config', async () => {
        const fixture = await setup(enduroDto(), { category: EN });
        button('Adicionar CH')!.click();
        fixture.detectChanges();
        expect(byLabel('Nome do CH 1').value).toBe('CH1');
        expect(byLabel('Tempo ideal do CH 1').value).toBe('1:00');
        button('Adicionar CH')!.click();
        fixture.detectChanges();
        [...el.querySelectorAll('button')].find((b) => b.getAttribute('aria-label') === 'Remover CH1')!.click();
        fixture.detectChanges();
        await save();
        const req = http.expectOne(rulesUrl(EVENT_ID, EN.id));
        const controls = req.request.body.config.controls as { key: string; name: string; idealOffsetMinutes: number }[];
        expect(controls).toHaveLength(1);
        expect(controls[0]!.name).toBe('CH2');
        expect(controls[0]!.key).toMatch(/^ch_[a-z0-9]{8}$/);
        req.flush(enduroDto());
      });

      it('"Sem limite" desabilita o atraso máximo e grava null', async () => {
        const fixture = await setup(enduroDto({ config: structuredClone(WITH_CH) }), { category: EN });
        const check = [...el.querySelectorAll<HTMLInputElement>('input[type=checkbox]')].find((c) => c.parentElement?.textContent?.includes('Sem limite'))!;
        expect(check.checked).toBe(false);
        check.click();
        fixture.detectChanges();
        await fixture.whenStable();
        expect(byLabel('Atraso máximo').disabled).toBe(true);
        await save();
        const req = http.expectOne(rulesUrl(EVENT_ID, EN.id));
        expect(req.request.body.config.chPenalty.maxLateMinutes).toBeNull();
        req.flush(enduroDto());
      });

      it('tempo ideal mal digitado mostra erro e não chama a API', async () => {
        const fixture = await setup(enduroDto({ config: structuredClone(WITH_CH) }), { category: EN });
        type(byLabel('Tempo ideal do CH 1'), '1h30');
        type(byLabel('Por minuto de atraso'), '30');
        fixture.detectChanges();
        await save();
        await fixture.whenStable();
        http.expectNone(rulesUrl(EVENT_ID, EN.id));
        expect(el.textContent).toContain('Use horas:minutos, ex.: 1:30.');
        expect(el.textContent).toContain('Use minutos:segundos, ex.: 0:30.');
      });

      it('mostra as mensagens do schema: ordem crescente, nome repetido com especial e limite', async () => {
        const fixture = await setup(enduroDto({ config: structuredClone(WITH_CH) }), { category: EN });
        type(byLabel('Tempo ideal do CH 1'), '5:00');
        type(byLabel('Tolerância'), '70');
        fixture.detectChanges();
        await save();
        await fixture.whenStable();
        http.expectNone(rulesUrl(EVENT_ID, EN.id));
        expect(el.textContent).toContain('Os tempos ideais dos CH precisam estar em ordem crescente.');
        expect(el.textContent).toContain('Use no máximo 60 minutos de tolerância.');
        type(byLabel('Tempo ideal do CH 1'), '1:15');
        type(byLabel('Tolerância'), '2');
        type(byLabel('Nome do CH 2'), 'es1');
        fixture.detectChanges();
        await fixture.whenStable();
        expect(el.textContent).toContain('Os nomes das especiais e dos CH devem ser diferentes.');
      });

      it('categoria congelada com CH: pede motivo e envia CH junto', async () => {
        const fixture = await setup(enduroDto({ saved: true, frozen: true, config: structuredClone(WITH_CH), current: V1, history: [V1] }), { category: EN });
        type(byLabel('Tolerância'), '3');
        type(input('Motivo'), 'Tolerância ampliada');
        fixture.detectChanges();
        await save();
        const req = http.expectOne(rulesUrl(EVENT_ID, EN.id));
        expect(req.request.body.reason).toBe('Tolerância ampliada');
        expect(req.request.body.config.controls).toHaveLength(2);
        expect(req.request.body.config.chPenalty.toleranceMinutes).toBe(3);
        req.flush(enduroDto());
      });

      it.each([
        ['não congelada', false],
        ['congelada', true],
      ])('restaurar o modelo pronto (%s) mantém os CH e a penalidade', async (_name, frozen) => {
        const fixture = await setup(
          enduroDto({ saved: true, frozen, config: structuredClone(WITH_CH), ...(frozen ? { current: V1, history: [V1] } : {}) }),
          { category: EN },
        );
        button('Restaurar modelo pronto')!.click();
        fixture.detectChanges();
        if (frozen) type(input('Motivo'), 'Voltando os pontos ao padrão');
        fixture.detectChanges();
        await save();
        const req = http.expectOne(rulesUrl(EVENT_ID, EN.id));
        expect(req.request.body.config.controls).toEqual(WITH_CH.controls);
        expect(req.request.body.config.chPenalty).toEqual(WITH_CH.chPenalty);
        req.flush(enduroDto());
      });

      it('CH com nome apagado ainda tem rótulo nos botões', async () => {
        const fixture = await setup(enduroDto({ config: structuredClone(WITH_CH) }), { category: EN });
        type(byLabel('Nome do CH 1'), '');
        fixture.detectChanges();
        const labels = [...el.querySelectorAll('button')].map((b) => b.getAttribute('aria-label'));
        expect(labels).toContain('Remover CH sem nome nº 1');
        expect(labels).not.toContain('Remover ');
      });

      it('erro da API em CH aparece no campo', async () => {
        const fixture = await setup(enduroDto({ config: structuredClone(WITH_CH) }), { category: EN });
        await save();
        http
          .expectOne(rulesUrl(EVENT_ID, EN.id))
          .flush({ code: 'VALIDATION', message: 'Confira os campos.', details: [{ field: 'controls.1.idealOffsetMinutes', message: 'Tempo recusado.' }] }, { status: 400, statusText: 'Bad Request' });
        await settle();
        await fixture.whenStable();
        expect(el.textContent).toContain('Tempo recusado.');
      });
    });
  });
});
