import type { StartType } from './config.js';

/**
 * Grid de largada de uma bateria (ordem dos pilotos no gate). Função PURA e determinística:
 * mesmas entradas + mesma semente = mesmo grid. Por isso o sorteio pode ser reproduzido e
 * auditado: quem gerou o grid guarda a semente usada.
 *
 * - GRID_DRAW (sorteio): embaralhamento Fisher-Yates com um gerador pseudoaleatório semeado.
 * - GRID_REGISTRATION_ORDER: quem se inscreveu primeiro larga na frente.
 */

export interface GridEntry {
  registrationId: string;
  /** Instante da inscrição (ms desde 1970), usado na ordem de inscrição. */
  registeredAtMs: number;
}

/**
 * Gerador pseudoaleatório "mulberry32": pequeno, rápido e com boa distribuição para sorteios.
 * NÃO é criptográfico; a imprevisibilidade vem da semente, gerada com segurança fora daqui.
 */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}

/** Desempate estável por id (a ordem em que o banco devolveu os inscritos não influencia o grid). */
const byId = (a: GridEntry, b: GridEntry) => (a.registrationId < b.registrationId ? -1 : a.registrationId > b.registrationId ? 1 : 0);

/**
 * Devolve os ids das inscrições na ordem do grid (posição 1 = primeiro do array).
 * @param seed inteiro de 32 bits; obrigatório no sorteio, ignorado na ordem de inscrição.
 */
export function buildGrid(method: StartType, entries: readonly GridEntry[], seed: number): string[] {
  if (method === 'GRID_REGISTRATION_ORDER') {
    return [...entries].sort((a, b) => a.registeredAtMs - b.registeredAtMs || byId(a, b)).map((e) => e.registrationId);
  }
  if (!Number.isInteger(seed) || seed < 0 || seed > 0xffff_ffff) throw new Error(`Semente de sorteio inválida: ${seed}`);
  // Parte de uma ordem canônica (por id) e embaralha: o resultado depende só dos inscritos e da semente.
  const order = [...entries].sort(byId).map((e) => e.registrationId);
  const random = mulberry32(seed);
  for (let i = order.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [order[i], order[j]] = [order[j]!, order[i]!];
  }
  return order;
}
