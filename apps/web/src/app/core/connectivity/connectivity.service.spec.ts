import { TestBed } from '@angular/core/testing';
import { ConnectivityService } from './connectivity.service';

describe('ConnectivityService', () => {
  it('online combina navegador, simulação e a última resposta do servidor', () => {
    const connectivity = TestBed.inject(ConnectivityService);
    expect(connectivity.online()).toBe(true);

    connectivity.reportServer(false); // rede existe, mas o servidor não respondeu
    expect(connectivity.online()).toBe(false);
    expect(connectivity.networkAvailable()).toBe(true); // ainda vale tentar de novo

    connectivity.reportServer(true);
    expect(connectivity.online()).toBe(true);

    connectivity.simulateOffline.set(true);
    expect(connectivity.online()).toBe(false);
    expect(connectivity.networkAvailable()).toBe(false);
  });

  it('evento offline/online do navegador', () => {
    const connectivity = TestBed.inject(ConnectivityService);
    window.dispatchEvent(new Event('offline'));
    expect(connectivity.online()).toBe(false);
    expect(connectivity.networkAvailable()).toBe(false);
    window.dispatchEvent(new Event('online'));
    expect(connectivity.online()).toBe(true);
  });
});

describe('ConnectivityService: falha do servidor não fica presa', () => {
  it('evento online do navegador esquece a falha antiga do servidor', () => {
    const connectivity = TestBed.inject(ConnectivityService);
    connectivity.reportServer(false);
    expect(connectivity.online()).toBe(false);
    window.dispatchEvent(new Event('online'));
    expect(connectivity.online()).toBe(true);
  });
});
