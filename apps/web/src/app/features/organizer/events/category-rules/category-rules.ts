import { NgTemplateOutlet } from '@angular/common';
import { httpResource } from '@angular/common/http';
import { ChangeDetectionStrategy, Component, computed, inject, input, linkedSignal, signal } from '@angular/core';
import { FormField as SignalFormField, applyEach, disabled, form, submit, validate } from '@angular/forms/signals';
import { RouterLink } from '@angular/router';
import {
  ENDURO_TEMPLATE,
  ENDURO_TIEBREAKS,
  ENDURO_TIEBREAK_LABELS,
  type EnduroConfigV1,
  MOTOCROSS_TEMPLATE,
  type MotocrossConfigV1,
  type RaceConfig,
  START_LABELS,
  START_TYPES,
  TIEBREAKS,
  TIEBREAK_LABELS,
} from '@mxpro/rules-engine';
import {
  type EventCategoryDto,
  type EventCategoryRulesDto,
  type EventDto,
  MODALITIES,
  MODALITY_LABELS,
  type Modality,
  type RulesVersionDto,
} from '@mxpro/shared';
import { SessionService } from '../../../../core/auth/session.service';
import { toApiProblem } from '../../../../core/http/api-problem';
import { formatEventDay, formatEventTime } from '../../../../shared/format/date-time';
import { parseRaceTime } from '../../../../shared/format/race-time';
import { Button } from '../../../../shared/ui/button/button';
import { Card } from '../../../../shared/ui/card/card';
import { Control, FormField } from '../../../../shared/ui/form-field/form-field';
import { StatusBadge } from '../../../../shared/ui/status-badge/status-badge';
import { ToastService } from '../../../../shared/ui/toast/toast.service';
import { EVENTS_URL, EventsApi, eventCategoriesUrl, rulesUrl } from '../events-api';
import {
  type EnduroFormModel,
  MAX_CONTROLS,
  MAX_SPECIALS,
  chIssues,
  specialErrorIndex,
  toEnduroConfig,
  toEnduroFormModel,
  withMovedControl,
  withMovedSpecial,
  withNewControl,
  withNewSpecial,
  withoutControl,
  restoredEnduroModel,
  withoutSpecial,
} from './enduro-form-model';
import {
  type RulesFormModel,
  SERVER_FIELD_MAP,
  parseCount,
  parseDuration,
  parseSeconds,
  pointValueError,
  pointsOrderError,
  reasonError,
  toConfig,
  toFormModel,
  withAddedPoint,
  withoutLastPoint,
} from './rules-form-model';

type FieldName = keyof RulesFormModel;

/** Cartões de "Modelo de prova" (PDF, página 4). Só o Motocross já tem regras no motor. */
const MODEL_CARDS: { modality: Modality; label: string }[] = MODALITIES.map((modality) => ({
  modality,
  label: { ENDURO_REGULARITY: 'Enduro Regul.', SUPERCROSS: 'Supercross' }[modality as string] ?? MODALITY_LABELS[modality],
}));
/** Cada modalidade tem o seu formulário; a configuração de outra modalidade nunca entra nele (cai no modelo pronto). */
const motocrossOrTemplate = (config: RaceConfig | null | undefined): MotocrossConfigV1 => (config?.modality === 'MOTOCROSS' ? config : MOTOCROSS_TEMPLATE);
const enduroOrTemplate = (config: RaceConfig | null | undefined): EnduroConfigV1 => (config?.modality === 'ENDURO' ? config : ENDURO_TEMPLATE);

const SUPPORTED: ReadonlySet<Modality> = new Set(['MOTOCROSS', 'ENDURO']);

const FINISH_OPTIONS = [
  { id: 'TIME_PLUS_LAPS', label: 'Tempo + voltas' },
  { id: 'FIXED_LAPS', label: 'Número fixo de voltas' },
] as const;

/** Erro de validação no formato do Signal Forms (o `kind` identifica a regra). */
type EnduroOtherField = 'specials' | 'controls' | 'points' | 'tiebreak' | 'reason' | 'chLate' | 'chEarly' | 'chTolerance' | 'chMaxLate';

const fail = (message: string) => ({ kind: 'rules', message });

/** Inteiro entre min e max, ou a mensagem de erro. */
function countError(text: string, min: number, max: number, what: string): string | undefined {
  const n = parseCount(text);
  if (n === null) return `Use um número inteiro de ${what}.`;
  if (n < min) return `Use pelo menos ${min}.`;
  if (n > max) return `Use no máximo ${max}.`;
  return undefined;
}

/**
 * Regras da prova de UMA categoria do evento (PDF, página 4: "Configuração da prova").
 * Rota: /painel/eventos/:id/categorias/:eventCategoryId/regras.
 *
 * Os dois parâmetros da URL chegam como `input()` (withComponentInputBinding). Quando o
 * organizador troca de categoria pelos atalhos do topo, só o input muda: o `httpResource` das
 * regras busca a nova categoria e o formulário (um `linkedSignal`) se refaz a partir dela.
 */
@Component({
  selector: 'app-category-rules',
  imports: [NgTemplateOutlet, RouterLink, SignalFormField, FormField, Control, Button, Card, StatusBadge],
  templateUrl: './category-rules.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class CategoryRules {
  private readonly api = inject(EventsApi);
  private readonly toasts = inject(ToastService);
  private readonly session = inject(SessionService);

  /** :id da rota (evento). */
  readonly id = input.required<string>();
  /** :eventCategoryId da rota (categoria DO EVENTO, com modalidade, valor e regras). */
  readonly eventCategoryId = input.required<string>();

  protected readonly event = httpResource<EventDto>(() => `${EVENTS_URL}/${this.id()}`);
  protected readonly categories = httpResource<{ categories: EventCategoryDto[] }>(() => eventCategoriesUrl(this.id()));
  protected readonly rules = httpResource<EventCategoryRulesDto>(() => rulesUrl(this.id(), this.eventCategoryId()));

  protected readonly category = computed(() =>
    this.categories.value()?.categories.find((c) => c.id === this.eventCategoryId()),
  );
  protected readonly modalityLabel = computed(() => {
    const c = this.category();
    return c ? MODALITY_LABELS[c.modality] : '';
  });

  protected readonly canEdit = computed(() => this.session.user()?.role === 'ORGANIZER');
  protected readonly locked = computed(() => ['CANCELED', 'FINISHED'].includes(this.event.value()?.status ?? ''));
  protected readonly frozen = computed(() => this.rules.value()?.frozen ?? false);
  protected readonly readOnly = computed(() => !this.canEdit() || this.locked() || !this.rules.value()?.supported);

  /** Enduro ou Motocross: decide qual formulário a tela mostra. */
  protected readonly isEnduro = computed(() => this.category()?.modality === 'ENDURO');
  protected readonly maxSpecials = MAX_SPECIALS;
  protected readonly maxControls = MAX_CONTROLS;

  protected readonly modelCards = MODEL_CARDS.map((c) => ({ ...c, ready: SUPPORTED.has(c.modality) }));
  protected readonly startOptions = START_TYPES.map((id) => ({ id, label: START_LABELS[id] }));
  protected readonly finishOptions = FINISH_OPTIONS;
  protected readonly tiebreakOptions = TIEBREAKS.map((id) => ({ id, label: TIEBREAK_LABELS[id] }));
  protected readonly enduroTiebreakOptions = ENDURO_TIEBREAKS.map((id) => ({ id, label: ENDURO_TIEBREAK_LABELS[id] }));

  /**
   * O formulário parte da configuração em vigor. `linkedSignal`: é um signal GRAVÁVEL (o
   * formulário escreve nele a cada tecla) que volta a ser calculado quando a fonte muda —
   * ao abrir outra categoria ou quando o salvar devolve a versão nova.
   */
  protected readonly model = linkedSignal<RulesFormModel>(() => toFormModel(motocrossOrTemplate(this.rules.value()?.config)));

  protected readonly rulesForm = form(this.model, (p) => {
    disabled(p, { when: () => this.readOnly() });
    const timed = () => this.model().finishType === 'TIME_PLUS_LAPS';

    validate(p.duration, ({ value }) => {
      if (!timed()) return undefined;
      const ms = parseDuration(value());
      if (ms === null) return fail('Use minutos, ex.: 20 (ou 20:30).');
      if (ms < 60_000) return fail('Use pelo menos 1 minuto.');
      return ms > 180 * 60_000 ? fail('Use no máximo 3 horas.') : undefined;
    });
    validate(p.extraLaps, ({ value }) => {
      const message = timed() ? countError(value(), 0, 10, 'voltas') : undefined;
      return message ? fail(message) : undefined;
    });
    validate(p.laps, ({ value }) => {
      const message = timed() ? undefined : countError(value(), 1, 200, 'voltas');
      return message ? fail(message) : undefined;
    });
    validate(p.heatsPerCategory, ({ value }) => {
      const message = countError(value(), 1, 10, 'baterias');
      return message ? fail(message) : undefined;
    });
    validate(p.minLap, ({ value }) => {
      const ms = parseRaceTime(value());
      if (ms === null) return fail('Use minutos:segundos.milésimos, ex.: 0:45.000.');
      return ms > 30 * 60_000 ? fail('Use no máximo 30 minutos.') : undefined;
    });
    validate(p.penalty, ({ value }) => {
      const ms = parseSeconds(value());
      if (ms === null) return fail('Use segundos, ex.: 10 ou 2,5.');
      return ms > 600_000 ? fail('Use no máximo 600 segundos (10 minutos).') : undefined;
    });
    validate(p.minLeaderLapsPct, ({ value }) => {
      const message = countError(value(), 0, 100, 'por cento');
      return message ? fail(message) : undefined;
    });
    // applyEach: a mesma regra para cada posição da tabela de pontos (regras em rules-form-model.ts,
    // as mesmas do Enduro).
    applyEach(p.points, (position) => {
      validate(position, ({ value }) => {
        const message = pointValueError(value());
        return message ? fail(message) : undefined;
      });
    });
    validate(p.points, ({ value }) => {
      const message = pointsOrderError(value());
      return message ? fail(message) : undefined;
    });
    validate(p.reason, ({ value }) => {
      const message = reasonError(value(), this.frozen(), 'A categoria já largou: informe o motivo da mudança (ao menos 5 caracteres).');
      return message ? fail(message) : undefined;
    });
  });

  // ─── Enduro: especiais + pontos + desempate ───
  /** Mesmo padrão do motocross: um `linkedSignal` que se refaz quando a categoria ou a versão salva muda. */
  protected readonly enduroModel = linkedSignal<EnduroFormModel>(() => toEnduroFormModel(enduroOrTemplate(this.rules.value()?.config)));

  /** `computed` guarda o resultado e só recalcula quando o modelo muda; vários validadores o reaproveitam. */
  private readonly ch = computed(() => chIssues(this.enduroModel()));

  protected readonly enduroForm = form(this.enduroModel, (p) => {
    disabled(p, { when: () => this.readOnly() });
    // applyEach: a mesma regra para cada especial da lista (e, mais abaixo, para cada posição de pontos).
    applyEach(p.specials, (special) => {
      validate(special.name, ({ value }) => {
        const name = value().trim();
        if (!name) return fail('Informe o nome da especial.');
        if (name.length > 20) return fail('Use no máximo 20 caracteres no nome.');
        const same = this.enduroModel().specials.filter((s) => s.name.trim().toLowerCase() === name.toLowerCase()).length;
        return same > 1 ? fail('Já existe uma especial com este nome.') : undefined;
      });
    });
    // CH e penalidade: os textos e o schema do motor são checados juntos em `chIssues` (um `computed`
    // que se refaz a cada tecla); cada validador só devolve a parte que cabe ao seu campo.
    applyEach(p.controls, (control) => {
      // `valueOf(control.key)`: a key estável do CH acha a posição dele na lista de erros.
      validate(control.name, ({ valueOf }) => {
        const message = this.ch().controls[this.controlIndex(valueOf(control.key))]?.name;
        return message ? fail(message) : undefined;
      });
      validate(control.ideal, ({ valueOf }) => {
        const message = this.ch().controls[this.controlIndex(valueOf(control.key))]?.ideal;
        return message ? fail(message) : undefined;
      });
    });
    validate(p.controls, () => (this.ch().list ? fail(this.ch().list!) : undefined));
    validate(p.chLate, () => (this.ch().late ? fail(this.ch().late!) : undefined));
    validate(p.chEarly, () => (this.ch().early ? fail(this.ch().early!) : undefined));
    validate(p.chTolerance, () => (this.ch().tolerance ? fail(this.ch().tolerance!) : undefined));
    // Com "Sem limite" marcado o campo fica desabilitado (e fora da validação).
    disabled(p.chMaxLate, { when: () => this.enduroModel().chNoMaxLate });
    validate(p.chMaxLate, () => (this.enduroModel().chNoMaxLate || !this.ch().maxLate ? undefined : fail(this.ch().maxLate!)));
    applyEach(p.points, (position) => {
      validate(position, ({ value }) => {
        const message = pointValueError(value());
        return message ? fail(message) : undefined;
      });
    });
    validate(p.points, ({ value }) => {
      const message = pointsOrderError(value());
      return message ? fail(message) : undefined;
    });
    validate(p.reason, ({ value }) => {
      const message = reasonError(value(), this.frozen(), 'Já há tempos digitados: informe o motivo da mudança (ao menos 5 caracteres).');
      return message ? fail(message) : undefined;
    });
  });
  protected readonly enduroPointsRows = computed(() => Math.ceil(this.enduroModel().points.length / 2));
  /** Erros da API por especial (índice) e geral (lista, pontos, desempate, motivo). */
  private readonly enduroServerErrors = signal<{ special: Record<number, string>; control: Record<string, string>; other: Partial<Record<EnduroOtherField, string>> }>({ special: {}, control: {}, other: {} });
  private readonly enduroRejected = signal<string | null>(null);
  private readonly enduroUnchanged = computed(() => this.enduroRejected() === JSON.stringify(this.enduroModel()));

  protected specialError(index: number): string | null {
    const server = this.enduroUnchanged() ? this.enduroServerErrors().special[index] : undefined;
    const state = this.enduroForm.specials[index]?.name();
    if (!state?.touched()) return server ?? null;
    return state.errors()[0]?.message ?? server ?? null;
  }

  /** Erro do nome ou do tempo ideal do CH (`field` = nome do campo no modelo/API). */
  protected controlError(index: number, field: 'name' | 'ideal'): string | null {
    const server = this.enduroUnchanged() ? this.enduroServerErrors().control[`${index}.${field}`] : undefined;
    const state = this.enduroForm.controls[index]?.[field]();
    if (!state?.touched()) return server ?? null;
    return state.errors()[0]?.message ?? server ?? null;
  }

  protected enduroFieldError(name: EnduroOtherField): string | null {
    const server = this.enduroUnchanged() ? this.enduroServerErrors().other[name] : undefined;
    // A lista de CH mostra o erro sempre (o campo da lista inteira nunca recebe foco/toque).
    if (name === 'controls') return this.ch().list ?? server ?? null;
    if (name === 'specials') return server ?? null;
    const state = this.enduroForm[name]();
    if (!state.touched()) return server ?? null;
    return state.errors()[0]?.message ?? server ?? null;
  }

  protected addSpecial(): void {
    this.enduroModel.update((m) => withNewSpecial(m));
  }
  protected removeSpecial(index: number): void {
    this.enduroModel.update((m) => withoutSpecial(m, index));
  }
  protected moveSpecial(index: number, delta: -1 | 1): void {
    this.enduroModel.update((m) => withMovedSpecial(m, index, delta));
  }
  private controlIndex(key: string): number {
    return this.enduroModel().controls.findIndex((c) => c.key === key);
  }

  protected addControl(): void {
    this.enduroModel.update((m) => withNewControl(m));
  }
  protected removeControl(index: number): void {
    this.enduroModel.update((m) => withoutControl(m, index));
  }
  protected moveControl(index: number, delta: -1 | 1): void {
    this.enduroModel.update((m) => withMovedControl(m, index, delta));
  }
  protected restoreEnduroTemplate(): void {
    // Mantém as keys atuais: as especiais que ficam não podem perder os tempos já digitados.
    this.enduroModel.update((m) => restoredEnduroModel(m, ENDURO_TEMPLATE));
    this.toasts.show('Valores do modelo pronto aplicados. Salve para usar.', { tone: 'info' });
  }

  protected onSubmitEnduro(event: Event): void {
    event.preventDefault();
    this.error.set(null);
    void submit(this.enduroForm, async () => {
      const config = toEnduroConfig(this.enduroModel());
      if (!config) return undefined;
      const reason = this.enduroModel().reason.trim();
      const name = this.category()?.category.name ?? 'categoria';
      this.busy.set(true);
      try {
        const saved = await this.api.saveRules(this.id(), this.eventCategoryId(), reason ? { config, reason } : { config });
        this.rules.set(saved);
        this.enduroForm().reset();
        this.enduroServerErrors.set({ special: {}, control: {}, other: {} });
        this.toasts.show(
          this.frozen() ? `${name}: versão ${saved.current?.version} das regras salva.` : `${name}: regras salvas.`,
          { tone: 'ok' },
        );
      } catch (err) {
        const problem = toApiProblem(err);
        const errors: { special: Record<number, string>; control: Record<string, string>; other: Partial<Record<EnduroOtherField, string>> } = { special: {}, control: {}, other: {} };
        for (const [path, message] of Object.entries(problem.fields)) {
          const index = specialErrorIndex(path);
          if (index !== null) errors.special[index] ??= message;
          else if (/^controls\.\d+\.(name|idealOffsetMinutes)$/.test(path)) {
            const [, i, field] = /^controls\.(\d+)\.(\w+)$/.exec(path)!;
            errors.control[`${i}.${field === 'name' ? 'name' : 'ideal'}`] ??= message;
          } else if (path === 'controls' || path.startsWith('controls.')) errors.other.controls ??= message;
          else if (path.startsWith('chPenalty.')) {
            const field = { latePerMinuteMs: 'chLate', earlyPerMinuteMs: 'chEarly', toleranceMinutes: 'chTolerance', maxLateMinutes: 'chMaxLate' }[path.slice(10)] as EnduroOtherField | undefined;
            if (field) errors.other[field] ??= message;
          } else if (path === 'specials' || path.startsWith('specials.')) errors.other.specials ??= message;
          else if (path.startsWith('points')) errors.other.points ??= message;
          else if (path === 'tiebreak' || path === 'reason') errors.other[path] ??= message;
        }
        this.enduroServerErrors.set(errors);
        this.enduroRejected.set(JSON.stringify(this.enduroModel()));
        this.error.set(problem.message);
      } finally {
        this.busy.set(false);
      }
      return undefined;
    });
  }

  /** Tabela de pontos em duas colunas (1º–10º | 11º–20º): a lista desce coluna a coluna. */
  protected readonly pointsRows = computed(() => Math.ceil(this.model().points.length / 2));

  // ─── Erros que vieram da API ───
  private readonly serverErrors = signal<Partial<Record<FieldName, string>>>({});
  /** Valores recusados: o erro do servidor some assim que o organizador muda algo. */
  private readonly rejected = signal<string | null>(null);
  private readonly unchangedSinceRejection = computed(() => this.rejected() === JSON.stringify(this.model()));

  /**
   * Contexto do `<ng-template #pointsCard>` e do `#formActions`: os dois formulários (Motocross e
   * Enduro) desenham a MESMA tabela de pontos e o mesmo rodapé de ações, cada um ligado ao seu
   * modelo. `ng-template` + `ngTemplateOutlet` reaproveita markup sem criar componente novo.
   */
  /** `computed`: só lê os campos do formulário quando o template pede (o modelo depende de inputs que ainda não chegaram). */
  protected readonly motocrossView = computed(() => ({
    points: this.rulesForm.points,
    reason: this.rulesForm.reason,
    rows: () => this.pointsRows(),
    count: () => this.model().points.length,
    pointsError: () => this.fieldError('points'),
    pointError: (i: number) => this.pointError(i),
    reasonError: () => this.fieldError('reason'),
    add: () => this.addPosition(),
    removeLast: () => this.removeLastPosition(),
    restore: () => this.restoreTemplate(),
    tiebreak: this.rulesForm.tiebreak,
    tiebreakError: () => this.fieldError('tiebreak'),
    tiebreakOptions: this.tiebreakOptions,
  }));
  protected readonly enduroView = computed(() => ({
    points: this.enduroForm.points,
    reason: this.enduroForm.reason,
    rows: () => this.enduroPointsRows(),
    count: () => this.enduroModel().points.length,
    pointsError: () => this.enduroFieldError('points'),
    pointError: (i: number) => {
      const state = this.enduroForm.points[i]?.();
      return state?.touched() ? (state.errors()[0]?.message ?? null) : null;
    },
    reasonError: () => this.enduroFieldError('reason'),
    add: () => this.enduroModel.update((m) => ({ ...m, points: withAddedPoint(m.points) })),
    removeLast: () => this.enduroModel.update((m) => ({ ...m, points: withoutLastPoint(m.points) })),
    restore: () => this.restoreEnduroTemplate(),
    tiebreak: this.enduroForm.tiebreak,
    tiebreakError: () => this.enduroFieldError('tiebreak'),
    tiebreakOptions: this.enduroTiebreakOptions,
  }));

  protected readonly error = signal<string | null>(null);
  protected readonly busy = signal(false);

  protected fieldError(name: FieldName): string | null {
    const server = this.unchangedSinceRejection() ? this.serverErrors()[name] : undefined;
    const state = this.rulesForm[name]();
    if (!state.touched()) return server ?? null;
    return state.errors()[0]?.message ?? server ?? null;
  }

  protected pointError(index: number): string | null {
    const state = this.rulesForm.points[index]?.();
    return state?.touched() ? (state.errors()[0]?.message ?? null) : null;
  }

  /** "sábado, 21/11 às 10:32 por Marina Duarte" no fuso do evento. */
  protected versionLine(v: RulesVersionDto): string {
    const tz = this.event.value()?.timeZone ?? 'America/Sao_Paulo';
    const who = v.createdBy ? ` por ${v.createdBy.name}` : '';
    return `${formatEventDay(v.updatedAt, tz).toLowerCase()} às ${formatEventTime(v.updatedAt, tz)}${who}`;
  }

  protected addPosition(): void {
    this.model.update((m) => ({ ...m, points: withAddedPoint(m.points) }));
  }

  protected removeLastPosition(): void {
    this.model.update((m) => ({ ...m, points: withoutLastPoint(m.points) }));
  }

  /** Volta aos valores do modelo pronto (só no formulário; vale ao salvar). */
  protected restoreTemplate(): void {
    this.model.update((m) => ({ ...toFormModel(MOTOCROSS_TEMPLATE), reason: m.reason }));
    this.toasts.show('Valores do modelo pronto aplicados. Salve para usar.', { tone: 'info' });
  }

  protected onSubmit(event: Event): void {
    event.preventDefault();
    this.error.set(null);
    void submit(this.rulesForm, async () => {
      const config = toConfig(this.model());
      if (!config) return undefined;
      const reason = this.model().reason.trim();
      const name = this.category()?.category.name ?? 'categoria';
      this.busy.set(true);
      try {
        const saved = await this.api.saveRules(this.id(), this.eventCategoryId(), reason ? { config, reason } : { config });
        // A resposta já é o estado novo: grava no resource sem buscar de novo. O linkedSignal
        // refaz o formulário a partir dela (e o motivo volta a ficar em branco).
        this.rules.set(saved);
        this.rulesForm().reset();
        this.serverErrors.set({});
        this.toasts.show(
          this.frozen() ? `${name}: versão ${saved.current?.version} das regras salva.` : `${name}: regras salvas.`,
          { tone: 'ok' },
        );
      } catch (err) {
        const problem = toApiProblem(err);
        const fields: Partial<Record<FieldName, string>> = {};
        for (const [path, message] of Object.entries(problem.fields)) {
          const field = SERVER_FIELD_MAP[path] ?? (path.startsWith('points') ? 'points' : undefined);
          if (field && !fields[field]) fields[field] = message;
        }
        this.serverErrors.set(fields);
        this.rejected.set(JSON.stringify(this.model()));
        this.error.set(problem.message);
      } finally {
        this.busy.set(false);
      }
      return undefined;
    });
  }
}
