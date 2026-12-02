/**
 * Cache em memória do ao vivo (spec §5.1): evita recalcular a classificação para cada espectador.
 * - Guarda a PROMESSA: dois pedidos ao mesmo tempo com cache vazio fazem um cálculo só.
 * - Validade curta (`ttlMs`) como rede de segurança para o que muda fora da pista (grid, patrocinadores,
 *   evento despublicado); o lote da pista invalida na hora pelo barramento.
 * - Tamanho limitado: a chave do geral do dia inclui `?dia=`, que vem de fora.
 */
export class LiveCache<T> {
  private readonly entries = new Map<string, { value: Promise<T>; expiresAt: number }>();

  constructor(
    private readonly ttlMs: number,
    private readonly maxEntries = 1000,
  ) {}

  get(key: string, load: () => Promise<T>): Promise<T> {
    const hit = this.entries.get(key);
    if (hit && hit.expiresAt > Date.now()) return hit.value;

    // Enquanto calcula, a entrada não vence (quem chegar junto espera o mesmo cálculo).
    const entry = { value: load(), expiresAt: Number.POSITIVE_INFINITY };
    this.entries.delete(key); // reinsere no fim: a ordem do Map vira "mais antigo primeiro"
    this.entries.set(key, entry);
    this.evict();
    entry.value.then(
      () => {
        entry.expiresAt = Date.now() + this.ttlMs;
      },
      () => {
        // Erro não fica guardado: o próximo pedido tenta de novo.
        if (this.entries.get(key) === entry) this.entries.delete(key);
      },
    );
    return entry.value;
  }

  delete(key: string): void {
    this.entries.delete(key);
  }

  deleteWhere(match: (key: string) => boolean): void {
    for (const key of [...this.entries.keys()]) if (match(key)) this.entries.delete(key);
  }

  clear(): void {
    this.entries.clear();
  }

  private evict(): void {
    if (this.entries.size <= this.maxEntries) return;
    const now = Date.now();
    for (const [key, e] of this.entries) if (e.expiresAt <= now) this.entries.delete(key);
    for (const key of this.entries.keys()) {
      if (this.entries.size <= this.maxEntries) break;
      this.entries.delete(key);
    }
  }
}
