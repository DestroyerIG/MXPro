/*
 * Sem zod de propósito: o tablet importa isto em tempo de execução e o bundle da cronometragem não pode
 * puxar os schemas (o módulo `timing.ts` chama zod no topo e não sai do bundle se for importado).
 */
/**
 * Mesmo nº de largada? "5" e "05" são o mesmo piloto quando os dois lados só têm dígitos (comparação
 * numérica, sem zeros à esquerda); qualquer outro formato compara exatamente. "5" nunca casa com "50".
 * Usado onde um nº digitado "fora da lista" é ligado a um piloto: no tablet e na API.
 */
export function sameRaceNumber(a: string, b: string): boolean {
  if (a === b) return true;
  const digits = /^\d+$/;
  if (!digits.test(a) || !digits.test(b)) return false;
  return a.replace(/^0+(?=\d)/, '') === b.replace(/^0+(?=\d)/, '');
}
