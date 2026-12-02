import { TestBed } from '@angular/core/testing';
import { type CanMatchFn, Router, provideRouter } from '@angular/router';
import { HttpTestingController } from '@angular/common/http/testing';
import { requireRoles } from './auth.guards';
import { ME_URL } from './session.service';
import { TEST_USERS, provideTestHttp } from './session.testing';

const CACHE_KEY = 'mxpro.session-user';

describe('requireRoles', () => {
  beforeEach(() => {
    localStorage.clear();
    TestBed.configureTestingModule({ providers: [provideRouter([{ path: '**', children: [] }]), provideTestHttp()] });
  });
  afterEach(() => localStorage.clear());

  const run = (guard: CanMatchFn) => TestBed.runInInjectionContext(() => guard({} as never, [] as never, [] as never));

  // Review Focus 3: recarregar a pista sem internet não pode mandar para o login.
  it('cronometrista com usuário guardado e API inacessível: deixa entrar (não manda para o login)', async () => {
    localStorage.setItem(CACHE_KEY, JSON.stringify(TEST_USERS.TIMEKEEPER));
    const result = await run(requireRoles('TIMEKEEPER', 'ORGANIZER'));
    expect(result).toBe(true);
    // A confirmação em segundo plano falha por falta de rede e nada muda.
    TestBed.inject(HttpTestingController).expectOne(ME_URL).error(new ProgressEvent('error'));
    await new Promise((resolve) => setTimeout(resolve));
    expect(TestBed.inject(Router).url).toBe('/');
  });

  it('sem usuário guardado e sem internet: vai para o login', async () => {
    const pending = run(requireRoles('TIMEKEEPER'));
    TestBed.inject(HttpTestingController).expectOne(ME_URL).error(new ProgressEvent('error'));
    const result = await pending;
    expect(String(result)).toContain('/entrar');
  });
});
