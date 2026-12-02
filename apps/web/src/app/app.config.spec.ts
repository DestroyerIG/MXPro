import { provideHttpClientTesting } from '@angular/common/http/testing';
import { ApplicationInitStatus } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { SwUpdate, type VersionEvent } from '@angular/service-worker';
import { Subject } from 'rxjs';
import { appConfig } from './app.config';
import { AppUpdate } from './core/pwa/app-update.service';

describe('appConfig', () => {
  it('cria o AppUpdate na partida: versão nova avisada ANTES da tela de pista abrir não se perde', async () => {
    const versionUpdates = new Subject<VersionEvent>();
    TestBed.configureTestingModule({
      providers: [
        ...appConfig.providers,
        provideHttpClientTesting(),
        { provide: SwUpdate, useValue: { isEnabled: true, versionUpdates, activateUpdate: vi.fn(async () => true), checkForUpdate: vi.fn(async () => false) } },
      ],
    });
    await TestBed.inject(ApplicationInitStatus).donePromise;

    // O usuário ainda está no login/lista quando o service worker avisa (o stream não repete o evento).
    versionUpdates.next({ type: 'VERSION_READY', currentVersion: { hash: 'a' }, latestVersion: { hash: 'b' } });

    // Só agora a tela de pista pede o AppUpdate.
    expect(TestBed.inject(AppUpdate).updateAvailable()).toBe(true);
  });
});
