import { ENDURO_TEMPLATE, type EnduroConfigV1, type EnduroTiebreak, enduroConfigSchema, newControlKey, newSpecialKey } from '@mxpro/rules-engine';
import { parseCount } from './rules-form-model';

/**
 * Modelo do formulário de regras do Enduro: especiais (key estável + nome digitado), pontos como
 * texto e o motivo (obrigatório depois que há tempos digitados). Funções puras, como no motocross.
 */
export interface EnduroFormModel {
  /** A `key` nunca muda (os tempos digitados apontam para ela); só o nome é editável. */
  specials: { key: string; name: string }[];
  /** CH: `key` estável; o tempo ideal é o texto `h:mm` digitado (minutos desde a largada). */
  controls: { key: string; name: string; ideal: string }[];
  /** Penalidade por minuto (texto `m:ss`), tolerância e atraso máximo (minutos, texto). */
  chLate: string;
  chEarly: string;
  chTolerance: string;
  chMaxLate: string;
  /** "Sem limite" marcado: o atraso máximo vira null na config. */
  chNoMaxLate: boolean;
  points: string[];
  tiebreak: EnduroTiebreak;
  reason: string;
}

export const MAX_SPECIALS = 30;
export const MAX_CONTROLS = 30;

/** Valor sugerido no campo "Atraso máximo" quando o organizador desmarca "Sem limite". */
const SUGGESTED_MAX_LATE = '60';

/** Minutos → "h:mm" (90 → "1:30"). */
export function minutesToHm(minutes: number): string {
  return `${Math.floor(minutes / 60)}:${String(minutes % 60).padStart(2, '0')}`;
}

/** "h:mm" (1 ou 2 dígitos de hora, minutos 00-59) → minutos inteiros, ou null se mal digitado. */
export function parseHm(text: string): number | null {
  const match = /^(\d{1,2}):([0-5]\d)$/.exec(text.trim());
  return match ? Number(match[1]) * 60 + Number(match[2]) : null;
}

/** ms → "m:ss" (90000 → "1:30"). Só vale para múltiplos de 1 s, que é o que o campo aceita. */
export function msToMinSec(ms: number): string {
  const total = Math.round(ms / 1000);
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`;
}

/** "m:ss" (segundos 00-59) → ms inteiros, ou null se mal digitado. */
export function parseMinSec(text: string): number | null {
  const match = /^(\d{1,2}):([0-5]\d)$/.exec(text.trim());
  return match ? (Number(match[1]) * 60 + Number(match[2])) * 1000 : null;
}

export function toEnduroFormModel(config: EnduroConfigV1): EnduroFormModel {
  return {
    specials: config.specials.map((s) => ({ key: s.key, name: s.name })),
    controls: config.controls.map((c) => ({ key: c.key, name: c.name, ideal: minutesToHm(c.idealOffsetMinutes) })),
    chLate: msToMinSec(config.chPenalty.latePerMinuteMs),
    chEarly: msToMinSec(config.chPenalty.earlyPerMinuteMs),
    chTolerance: String(config.chPenalty.toleranceMinutes),
    chMaxLate: String(config.chPenalty.maxLateMinutes ?? SUGGESTED_MAX_LATE),
    chNoMaxLate: config.chPenalty.maxLateMinutes === null,
    points: config.points.map(String),
    tiebreak: config.tiebreak,
    reason: '',
  };
}

/** Só chamada com o formulário válido; se algum ponto não puder ser lido devolve null (a API valida de novo). */
export function toEnduroConfig(m: EnduroFormModel): EnduroConfigV1 | null {
  const points = m.points.map(parseCount);
  if (points.some((p) => p === null)) return null;
  const chPenalty = parseChPenalty(m);
  const controls = m.controls.map((c) => ({ key: c.key, name: c.name.trim(), idealOffsetMinutes: parseHm(c.ideal) }));
  if (!chPenalty || controls.some((c) => c.idealOffsetMinutes === null)) return null;
  return {
    schemaVersion: 1,
    modality: 'ENDURO',
    specials: m.specials.map((s) => ({ key: s.key, name: s.name.trim() })),
    controls: controls as EnduroConfigV1['controls'],
    chPenalty,
    points: points as number[],
    tiebreak: m.tiebreak,
  };
}

/** Penalidade dos CH lida dos textos; null se algum campo estiver mal digitado. */
function parseChPenalty(m: EnduroFormModel): EnduroConfigV1['chPenalty'] | null {
  const latePerMinuteMs = parseMinSec(m.chLate);
  const earlyPerMinuteMs = parseMinSec(m.chEarly);
  const toleranceMinutes = parseCount(m.chTolerance);
  const maxLate = m.chNoMaxLate ? null : parseCount(m.chMaxLate);
  if (latePerMinuteMs === null || earlyPerMinuteMs === null || toleranceMinutes === null) return null;
  if (!m.chNoMaxLate && maxLate === null) return null;
  return { latePerMinuteMs, earlyPerMinuteMs, toleranceMinutes, maxLateMinutes: maxLate };
}

/** Erros de CH/penalidade, por campo. `list` vale para a lista de CH inteira. */
export interface ChIssues {
  controls: { name?: string; ideal?: string }[];
  list?: string;
  late?: string;
  early?: string;
  tolerance?: string;
  maxLate?: string;
}

const PENALTY_FIELD: Record<string, 'late' | 'early' | 'tolerance' | 'maxLate'> = {
  latePerMinuteMs: 'late',
  earlyPerMinuteMs: 'early',
  toleranceMinutes: 'tolerance',
  maxLateMinutes: 'maxLate',
};

/**
 * Valida os CH e a penalidade. Formato do texto (h:mm, m:ss, inteiro) é checado aqui; o resto
 * (limites, ordem crescente, nomes únicos entre ES e CH) vem do schema do motor, com as MESMAS
 * mensagens que a API devolveria. Só roda o schema quando todos os textos foram lidos.
 */
export function chIssues(m: EnduroFormModel): ChIssues {
  const out: ChIssues = { controls: m.controls.map(() => ({})) };
  m.controls.forEach((c, i) => {
    if (parseHm(c.ideal) === null) out.controls[i]!.ideal = 'Use horas:minutos, ex.: 1:30.';
  });
  if (parseMinSec(m.chLate) === null) out.late = 'Use minutos:segundos, ex.: 0:30.';
  if (parseMinSec(m.chEarly) === null) out.early = 'Use minutos:segundos, ex.: 0:30.';
  if (parseCount(m.chTolerance) === null) out.tolerance = 'Use um número inteiro de minutos.';
  if (!m.chNoMaxLate && parseCount(m.chMaxLate) === null) out.maxLate = 'Use um número inteiro de minutos.';
  // Pontos não interessam aqui: entram os do modelo pronto só para a config ficar completa.
  const config = toEnduroConfig({ ...m, points: ENDURO_TEMPLATE.points.map(String) });
  if (!config) return out;
  const result = enduroConfigSchema.safeParse(config);
  if (result.success) return out;
  for (const issue of result.error.issues) {
    const [head, index, field] = issue.path;
    if (head === 'controls' && typeof index === 'number') {
      const slot = out.controls[index];
      if (slot && field === 'name') slot.name ??= issue.message;
      else if (slot && field === 'idealOffsetMinutes') slot.ideal ??= issue.message;
    } else if (head === 'controls') {
      out.list ??= issue.message;
    } else if (head === 'chPenalty' && typeof index === 'string') {
      const key = PENALTY_FIELD[index];
      if (key) out[key] ??= issue.message;
    }
  }
  return out;
}

/** Acrescenta uma especial com chave nova e o primeiro nome `ES<n>` ainda livre. */
export function withNewSpecial(m: EnduroFormModel, random?: () => number): EnduroFormModel {
  if (m.specials.length >= MAX_SPECIALS) return m;
  const used = new Set(m.specials.map((s) => s.name.trim().toLowerCase()));
  const keys = new Set(m.specials.map((s) => s.key));
  let n = m.specials.length + 1;
  while (used.has(`es${n}`)) n++;
  let key = newSpecialKey(random);
  while (keys.has(key)) key = newSpecialKey(random);
  return { ...m, specials: [...m.specials, { key, name: `ES${n}` }] };
}

/** Acrescenta um CH com chave nova, o primeiro nome `CH<n>` livre e tempo ideal logo depois do último. */
export function withNewControl(m: EnduroFormModel, random?: () => number): EnduroFormModel {
  if (m.controls.length >= MAX_CONTROLS) return m;
  const used = new Set([...m.specials, ...m.controls].map((c) => c.name.trim().toLowerCase()));
  const keys = new Set(m.controls.map((c) => c.key));
  let n = m.controls.length + 1;
  while (used.has(`ch${n}`)) n++;
  let key = newControlKey(random);
  while (keys.has(key)) key = newControlKey(random);
  const last = m.controls.at(-1);
  const ideal = last ? (parseHm(last.ideal) ?? 0) + 60 : 60;
  return { ...m, controls: [...m.controls, { key, name: `CH${n}`, ideal: minutesToHm(Math.min(ideal, 1440)) }] };
}

/** Tira o CH da posição `index` (a lista de CH pode ficar vazia). */
export function withoutControl(m: EnduroFormModel, index: number): EnduroFormModel {
  return { ...m, controls: m.controls.filter((_, i) => i !== index) };
}

/** Troca o CH de lugar com o vizinho; a key acompanha o CH. */
export function withMovedControl(m: EnduroFormModel, index: number, delta: -1 | 1): EnduroFormModel {
  const target = index + delta;
  if (target < 0 || target >= m.controls.length) return m;
  const controls = [...m.controls];
  [controls[index], controls[target]] = [controls[target]!, controls[index]!];
  return { ...m, controls };
}

/** Tira a especial da posição `index` (sempre sobra ao menos uma). */
export function withoutSpecial(m: EnduroFormModel, index: number): EnduroFormModel {
  return m.specials.length > 1 ? { ...m, specials: m.specials.filter((_, i) => i !== index) } : m;
}

/** Troca a especial de lugar com a vizinha (`delta` -1 sobe, +1 desce). A key acompanha a especial. */
export function withMovedSpecial(m: EnduroFormModel, index: number, delta: -1 | 1): EnduroFormModel {
  const target = index + delta;
  if (target < 0 || target >= m.specials.length) return m;
  const specials = [...m.specials];
  [specials[index], specials[target]] = [specials[target]!, specials[index]!];
  return { ...m, specials };
}

/** Caminho do erro da API (`specials.1.name`) → índice da especial, ou null. */
export function specialErrorIndex(path: string): number | null {
  const match = /^specials\.(\d+)\.name$/.exec(path);
  return match ? Number(match[1]) : null;
}

/**
 * Modelo pronto, mas mantendo as `key`s atuais (na mesma ordem) para as especiais que continuam.
 * Com tempos já digitados, trocar a key soltaria o tempo da especial; só as especiais a mais do
 * modelo ganham a key do modelo, e as que sobram na lista atual saem.
 */
export function restoredEnduroModel(current: EnduroFormModel, template: EnduroConfigV1, random?: () => number): EnduroFormModel {
  const base = toEnduroFormModel(template);
  // Keys já em uso: as atuais que ficam (por posição) valem primeiro; nenhuma key sai repetida.
  const used = new Set(base.specials.map((_, i) => current.specials[i]?.key).filter((k): k is string => !!k));
  const specials = base.specials.map((s, i) => {
    const kept = current.specials[i]?.key;
    if (kept) return { key: kept, name: s.name };
    let key = s.key;
    while (used.has(key)) key = newSpecialKey(random);
    used.add(key);
    return { key, name: s.name };
  });
  // Os CH e a penalidade pertencem ao percurso, não ao modelo pronto (que só cobre especiais, pontos
  // e desempate): ficam como estão, com keys, nomes e tempos. Zerar os CH soltaria as passagens já
  // lançadas (elas apontam para a key do CH) e mudaria o resultado em silêncio.
  return {
    ...base,
    specials,
    controls: current.controls.map((c) => ({ ...c })),
    chLate: current.chLate,
    chEarly: current.chEarly,
    chTolerance: current.chTolerance,
    chMaxLate: current.chMaxLate,
    chNoMaxLate: current.chNoMaxLate,
    reason: current.reason,
  };
}
