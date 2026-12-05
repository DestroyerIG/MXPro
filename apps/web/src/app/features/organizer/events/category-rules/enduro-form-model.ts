import { DEFAULT_CH_PENALTY, type EnduroConfigV1, type EnduroTiebreak, newSpecialKey } from '@mxpro/rules-engine';
import { parseCount } from './rules-form-model';

/**
 * Modelo do formulário de regras do Enduro: especiais (key estável + nome digitado), pontos como
 * texto e o motivo (obrigatório depois que há tempos digitados). Funções puras, como no motocross.
 */
export interface EnduroFormModel {
  /** A `key` nunca muda (os tempos digitados apontam para ela); só o nome é editável. */
  specials: { key: string; name: string }[];
  points: string[];
  tiebreak: EnduroTiebreak;
  reason: string;
}

export const MAX_SPECIALS = 30;

export function toEnduroFormModel(config: EnduroConfigV1): EnduroFormModel {
  return {
    specials: config.specials.map((s) => ({ key: s.key, name: s.name })),
    points: config.points.map(String),
    tiebreak: config.tiebreak,
    reason: '',
  };
}

/** Só chamada com o formulário válido; se algum ponto não puder ser lido devolve null (a API valida de novo). */
export function toEnduroConfig(m: EnduroFormModel): EnduroConfigV1 | null {
  const points = m.points.map(parseCount);
  if (points.some((p) => p === null)) return null;
  return {
    schemaVersion: 1,
    modality: 'ENDURO',
    specials: m.specials.map((s) => ({ key: s.key, name: s.name.trim() })),
    // CH ainda não são editados na tela (tarefa de front): grava sem CH e com a penalidade padrão.
    controls: [],
    chPenalty: { ...DEFAULT_CH_PENALTY },
    points: points as number[],
    tiebreak: m.tiebreak,
  };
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
  return { ...base, specials, reason: current.reason };
}
