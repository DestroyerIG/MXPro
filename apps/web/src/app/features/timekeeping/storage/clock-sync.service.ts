import { Injectable, inject, signal } from '@angular/core';
import { TimingStore } from './timing-store.service';

interface Sample {
  rtt: number;
  offset: number;
}

const WINDOW = 5;
/** Relógio do sistema À FRENTE do monotônico acima disso = o aparelho dormiu (ou o relógio foi adiantado). */
const DRIFT_LIMIT_MS = 1_000;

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

  /**
   * Âncora do relógio local: um par (relógio do sistema, `performance.now()`) lido no mesmo instante.
   * Decisão: base monotônica (não pula com ajuste fino do relógio do sistema) REANCORADA quando se afasta
   * mais de 1 s do `Date.now()`. Motivo: no Android o `performance.now()` pode parar enquanto o tablet dorme;
   * sem reancorar, os toques depois de acordar sairiam com horário de minutos atrás. Ao reancorar, o offset
   * continua (vale para o sono), mas as amostras antigas saem e o relógio volta a "não sincronizado" até a
   * próxima resposta do servidor (se foi o relógio do sistema que mudou, a próxima amostra corrige).
   * Só reancora para a FRENTE. Relógio do sistema ATRÁS da base monotônica nunca é sono (o monotônico não
   * adianta sozinho): é um ajuste NTP/NITZ para trás, e reancorar faria os horários voltarem no tempo. Então
   * mantemos a base, contínua e crescente. Limite aceito: um ajuste para a frente não se distingue do sono
   * e reancora igual (horários saltam para a frente até a próxima amostra do servidor corrigir).
   */
  private anchor = { wall: Date.now(), mono: performance.now() };
  /** Valor de `localNow()` na última reancoragem: chamada enviada antes disso atravessou o sono. */
  private reanchoredAt = Number.NEGATIVE_INFINITY;

  /** Agora, em ms desde 1970 (inteiro), já corrigido pelo offset. */
  now(): number {
    return this.localNow() + this.offset();
  }

  /** Relógio local SEM correção (ms inteiros desde 1970). É a base de `record()`. Barato: chamado a cada toque. */
  localNow(): number {
    const mono = performance.now();
    const wall = Date.now();
    const local = this.anchor.wall + (mono - this.anchor.mono);
    if (wall - local <= DRIFT_LIMIT_MS) return Math.round(local); // inclui o relógio do sistema atrasado
    this.anchor = { wall, mono };
    this.reanchoredAt = wall;
    this.samples = [];
    this.isSynced.set(false);
    return Math.round(wall);
  }

  /**
   * `sentAt` e `receivedAt` devem ser valores de `localNow()`. Nunca `now()` (somaria o offset duas
   * vezes) e nunca `Date.now()` (pode pular com ajuste do relógio do sistema).
   */
  record(sentAt: number, receivedAt: number, serverNow: number): void {
    const rtt = receivedAt - sentAt;
    if (rtt < 0) return; // relógio andou para trás durante a chamada: amostra inútil
    if (sentAt < this.reanchoredAt) return; // a chamada atravessou uma reancoragem (o aparelho dormiu): inútil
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
