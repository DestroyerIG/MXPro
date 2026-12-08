/** Tempo em que os botões da faixa de avisos ignoram o toque depois de a faixa mudar. */
export const BAND_SETTLE_MS = 500;

/**
 * Trava curta contra "o botão mudou de lugar embaixo do dedo". Quem mexe no layout chama `changed()`; o botão
 * pergunta `settled()` antes de agir. Logo depois de uma mudança, o toque é ignorado (o dedo ia para outro
 * lugar); passado o intervalo, tudo funciona normalmente. Classe simples, sem Angular: fácil de testar.
 */
export class TapGuard {
  private changedAt = Number.NEGATIVE_INFINITY;

  constructor(private readonly settleMs = BAND_SETTLE_MS) {}

  changed(): void {
    this.changedAt = Date.now();
  }

  settled(): boolean {
    return Date.now() - this.changedAt >= this.settleMs;
  }
}
