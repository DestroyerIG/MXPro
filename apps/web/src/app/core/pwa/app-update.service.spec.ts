import { DOCUMENT } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { SwUpdate, type VersionEvent } from '@angular/service-worker';
import { Subject } from 'rxjs';
import { AppUpdate } from './app-update.service';

/** SwUpdate falso: o teste decide quando o service worker "avisa" que há versão nova. */
function setup(isEnabled = true) {
  const versionUpdates = new Subject<VersionEvent>();
  const sw = { isEnabled, versionUpdates, activateUpdate: vi.fn(async () => true), checkForUpdate: vi.fn(async () => false) };
  const reload = vi.fn();
  TestBed.configureTestingModule({
    providers: [
      { provide: SwUpdate, useValue: sw },
      { provide: DOCUMENT, useValue: { location: { reload } } },
    ],
  });
  return { app: TestBed.inject(AppUpdate), sw, versionUpdates, reload };
}

const ready: VersionEvent = {
  type: 'VERSION_READY',
  currentVersion: { hash: 'a' },
  latestVersion: { hash: 'b' },
};

describe('AppUpdate', () => {
  it('VERSION_READY liga o aviso e NÃO ativa nem recarrega sozinho', () => {
    const { app, sw, versionUpdates, reload } = setup();
    expect(app.updateAvailable()).toBe(false);

    versionUpdates.next({ type: 'VERSION_DETECTED', version: { hash: 'b' } });
    expect(app.updateAvailable()).toBe(false); // ainda baixando

    versionUpdates.next(ready);
    expect(app.updateAvailable()).toBe(true);
    expect(sw.activateUpdate).not.toHaveBeenCalled();
    expect(reload).not.toHaveBeenCalled();
  });

  it('falha ao instalar a versão nova não liga o aviso', () => {
    const { app, versionUpdates } = setup();
    versionUpdates.next({ type: 'VERSION_INSTALLATION_FAILED', version: { hash: 'b' }, error: 'x' });
    expect(app.updateAvailable()).toBe(false);
  });

  it('apply() (toque do usuário) ativa a versão nova e recarrega', async () => {
    const { app, sw, versionUpdates, reload } = setup();
    versionUpdates.next(ready);
    await app.apply();
    expect(sw.activateUpdate).toHaveBeenCalledTimes(1);
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('apply() recarrega mesmo se ativar a versão falhar (sem promessa rejeitada solta)', async () => {
    const { app, sw, reload } = setup();
    sw.activateUpdate.mockRejectedValueOnce(new Error('sem versão nova'));
    await expect(app.apply()).resolves.toBeUndefined();
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('sem service worker (ng serve, testes) nunca avisa', () => {
    const { app, versionUpdates } = setup(false);
    versionUpdates.next(ready);
    expect(app.updateAvailable()).toBe(false);
  });
});
