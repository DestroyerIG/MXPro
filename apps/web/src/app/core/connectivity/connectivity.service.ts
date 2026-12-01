import { DOCUMENT, Injectable, computed, inject, signal } from '@angular/core';

/**
 * Estado da conexão. Combina o que o navegador informa (eventos online/offline), uma simulação
 * manual (para testar a cronometragem "sem internet" sem desligar o Wi-Fi) e o resultado da última
 * chamada ao servidor.
 *
 * `navigator.onLine === true` só garante que há rede, não que o servidor responde. Por isso a
 * sincronização da cronometragem informa cada resultado em `reportServer`: falha conta como offline.
 */
@Injectable({ providedIn: 'root' })
export class ConnectivityService {
  private readonly window = inject(DOCUMENT).defaultView;
  private readonly browserOnline = signal(this.window?.navigator.onLine ?? true);
  private readonly serverReachable = signal(true);

  /** Simulação de queda de internet (ferramenta de desenvolvimento/treinamento). */
  readonly simulateOffline = signal(false);
  /** Há rede para TENTAR falar com o servidor (mesmo que a última tentativa tenha falhado). */
  readonly networkAvailable = computed(() => this.browserOnline() && !this.simulateOffline());
  /** Online de verdade: há rede e o servidor respondeu da última vez. */
  readonly online = computed(() => this.networkAvailable() && this.serverReachable());

  constructor() {
    // Service de root vive o app inteiro, então não há o que remover depois.
    this.window?.addEventListener('online', () => {
      this.browserOnline.set(true);
      this.serverReachable.set(true); // rede nova: a falha antiga do servidor não vale mais
    });
    this.window?.addEventListener('offline', () => this.browserOnline.set(false));
  }

  /**
   * Resultado da última chamada ao servidor: `false` = sem resposta (rede caiu, timeout, 5xx).
   * Quem informa `false` deve devolver `true` quando parar de checar (ex.: saiu da tela de pista),
   * senão o resto do app ficaria "offline" sem ninguém para conferir.
   */
  reportServer(ok: boolean): void {
    this.serverReachable.set(ok);
  }
}
