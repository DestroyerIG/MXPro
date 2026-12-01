import { Injectable, inject, signal } from '@angular/core';
import { TimingStore } from './timing-store.service';

interface Sample {
  rtt: number;
  offset: number;
}

const WINDOW = 5;

/**
 * Relógio da pista alinhado com o do servidor (o relógio do tablet pode estar errado).
 *
 * Cada resposta da API traz `serverNow`. Estimamos o offset assumindo que o servidor respondeu no
 * meio da ida e volta: `offset = serverNow - (enviadoEm + recebidoEm) / 2`. Entre as últimas 5
 * amostras usamos a de MENOR ida e volta, porque rede lenta/assimétrica é o que mais erra essa
 * suposição; a amostra mais rápida é a mais confiável.
 * O offset fica salvo no IndexedDB: ao recarregar offline, usamos o da última vez.
 */
@Injectable({ providedIn: 'root' })
export class ClockSync {
  private readonly store = inject(TimingStore);
  private samples: Sample[] = [];
  private lastSave: Promise<void> = Promise.resolve();

  private readonly offset = signal(0);
  private readonly isSynced = signal(false);
  /** Signals expostos como somente leitura: só `record`/`load` mudam o valor. */
  readonly offsetMs = this.offset.asReadonly();
  readonly synced = this.isSynced.asReadonly();

  /** Agora, em ms desde 1970 (inteiro), já corrigido pelo offset. `performance.now()` não pula com ajuste do relógio do sistema. */
  now(): number {
    return this.localNow() + this.offset();
  }

  /** Relógio local SEM correção (ms inteiros desde 1970). É a base de `record()`. */
  localNow(): number {
    return Math.round(performance.timeOrigin + performance.now());
  }

  /**
   * `sentAt` e `receivedAt` devem ser valores de `localNow()`. Nunca `now()` (somaria o offset duas
   * vezes) e nunca `Date.now()` (pode pular com ajuste do relógio do sistema).
   */
  record(sentAt: number, receivedAt: number, serverNow: number): void {
    const rtt = receivedAt - sentAt;
    if (rtt < 0) return; // relógio andou para trás durante a chamada: amostra inútil
    this.samples = [...this.samples, { rtt, offset: Math.round(serverNow - (sentAt + receivedAt) / 2) }].slice(-WINDOW);
    const best = this.samples.reduce((a, b) => (b.rtt < a.rtt ? b : a));
    this.offset.set(best.offset);
    this.isSynced.set(true);
    this.lastSave = this.store.setMeta('clock', { offsetMs: best.offset }).catch(() => undefined);
  }

  /** Espera a última gravação do offset terminar (útil em testes). */
  saved(): Promise<void> {
    return this.lastSave;
  }

  /**
   * Restaura só o offset salvo (melhor estimativa até a primeira resposta do servidor). Continua
   * "não sincronizado": a tela avisa "Relógio não sincronizado" até um `record()` novo.
   */
  async load(): Promise<void> {
    const saved = await this.store.getMeta<{ offsetMs: number }>('clock');
    if (saved && Number.isFinite(saved.offsetMs)) {
      this.offset.set(saved.offsetMs);
    }
  }
}
