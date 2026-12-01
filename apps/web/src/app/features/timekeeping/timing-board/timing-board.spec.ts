import { HttpTestingController } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, Router, convertToParamMap, provideRouter } from '@angular/router';
import Dexie from 'dexie';
import { provideTestHttp, signInAs } from '../../../core/auth/session.testing';
import { LOGOUT_URL, SessionService } from '../../../core/auth/session.service';
import { ConnectivityService } from '../../../core/connectivity/connectivity.service';
import { ToastService } from '../../../shared/ui/toast/toast.service';
import { ClockSync } from '../storage/clock-sync.service';
import { TIMING_DB_NAME } from '../storage/timing-db';
import { TimingStore } from '../storage/timing-store.service';
import { TEST_HEAT_ID, buildTestPack, localEvent, regId } from '../timing.testing';
import { TimingBoard } from './timing-board';

/** Voltas já dadas e tempo da última volta de cada piloto, como no PDF (página 6). */
const SEED: Record<string, { laps: number; lastLapMs: number }> = {
  '27': { laps: 7, lastLapMs: 72_431 },
  '14': { laps: 7, lastLapMs: 73_112 },
  '88': { laps: 6, lastLapMs: 74_011 },
  '05': { laps: 7, lastLapMs: 75_230 },
  '63': { laps: 6, lastLapMs: 75_902 },
  '31': { laps: 6, lastLapMs: 77_318 },
  '72': { laps: 7, lastLapMs: 73_804 },
  '19': { laps: 6, lastLapMs: 74_620 },
};
const ELAPSED_MS = (11 * 60 + 18) * 1000; // 20:00 - 11:18 = 08:42 restantes
const PENDING_AT_START = 14;

/** Grava no aparelho a largada e as passagens "de antes de abrir a tela"; as 14 últimas ficam pendentes. */
async function seedHeat(store: TimingStore, now: number): Promise<void> {
  await store.savePack(buildTestPack());
  const startAt = now - ELAPSED_MS;
  const events = [localEvent({ type: 'HEAT_START', deviceTimestamp: startAt, payload: { configVersionIds: [] } })];
  Object.entries(SEED).forEach(([raceNumber, { laps, lastLapMs }], index) => {
    // Última passagem ~1 min antes de abrir a tela: os primeiros toques dão voltas plausíveis (~1 min).
    let at = now - 62_000 - index * 2_000;
    const passes = [at];
    for (let lap = laps - 1; lap >= 1; lap--) {
      at -= lap === laps - 1 ? lastLapMs : lastLapMs + ((lap * 37 + index * 13) % 23) * 100;
      passes.unshift(at);
    }
    for (const t of passes) events.push(localEvent({ registrationId: regId(raceNumber), deviceTimestamp: t }));
  });
  events.sort((x, y) => x.deviceTimestamp - y.deviceTimestamp);
  events.forEach((e, i) => {
    e.syncState = i < events.length - PENDING_AT_START ? 'SYNCED' : 'PENDING';
  });
  for (const e of events) await store.add(e);
}

describe('TimingBoard (tela de pista)', () => {
  beforeAll(() => {
    // jsdom não implementa o <dialog> modal; basta abrir/fechar para testar a confirmação.
    HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) {
      this.open = true;
    };
    HTMLDialogElement.prototype.close ??= function (this: HTMLDialogElement) {
      this.open = false;
    };
  });
  beforeEach(async () => {
    await Dexie.delete(TIMING_DB_NAME);
  });
  afterEach(async () => {
    TestBed.inject(TimingStore).close();
    await Dexie.delete(TIMING_DB_NAME);
  });

  async function setup() {
    // A tela tem o botão Sair: precisa do HttpClient (falso) e do roteador; a bateria vem do endereço.
    TestBed.configureTestingModule({
      providers: [
        provideRouter([{ path: 'entrar', children: [] }]),
        provideTestHttp(),
        { provide: ActivatedRoute, useValue: { snapshot: { paramMap: convertToParamMap({ heatId: TEST_HEAT_ID }) } } },
      ],
    });
    await signInAs('TIMEKEEPER');
    await seedHeat(TestBed.inject(TimingStore), TestBed.inject(ClockSync).now());
    const fixture = TestBed.createComponent(TimingBoard);
    const el = fixture.nativeElement as HTMLElement;
    const stable = () => fixture.whenStable();
    /** Gravar no IndexedDB é assíncrono: espera a tela refletir (o toque só aparece depois de salvo). */
    const until = (check: () => void) =>
      vi.waitFor(
        async () => {
          await stable();
          check();
        },
        { timeout: 5000, interval: 25 },
      );
    const card = (n: string) =>
      Array.from(el.querySelectorAll<HTMLButtonElement>('app-pilot-card button')).find((b) =>
        b.getAttribute('aria-label')?.startsWith(`Número ${n},`),
      )!;
    const action = (label: string) =>
      Array.from(el.querySelectorAll<HTMLButtonElement>('footer button')).find((b) => b.textContent?.includes(label))!;
    const statusText = () => el.querySelector('header [role="status"]')?.textContent?.replace(/\s+/g, ' ').trim();
    const firstPass = () => el.querySelector('aside li')?.textContent?.replace(/\s+/g, ' ').trim();
    /** API falsa da sincronização: aceita todo lote enviado e responde que não há eventos de outros aparelhos. */
    const answerSync = () => {
      for (const req of TestBed.inject(HttpTestingController).match((r) => r.url.startsWith('/api/timekeeping/'))) {
        if (req.request.method === 'POST') {
          const ids = (req.request.body as { events: { id: string }[] }).events.map((e) => e.id);
          req.flush({ accepted: ids, rejected: [], warnings: [], serverNow: Date.now() });
        } else {
          req.flush({ events: [], nextCursor: null, serverNow: Date.now() });
        }
      }
    };
    await until(() => expect(el.querySelectorAll('app-pilot-card')).toHaveLength(8));
    return { fixture, el, stable, until, card, action, statusText, firstPass, answerSync };
  }

  it('abre como no PDF: 8 pilotos, relógio da bateria e OFFLINE com 14 pendentes', async () => {
    const { el, statusText } = await setup();
    expect(el.querySelectorAll('app-pilot-card')).toHaveLength(8);
    expect(el.querySelector('h1')?.textContent).toContain('BATERIA 1 • MX2');
    expect(el.querySelector('[role="timer"]')?.textContent).toMatch(/0?8:4[12]/);
    expect(el.textContent).toContain('Cronometrista: Ana Souza');
    expect(statusText()).toContain('OFFLINE - 14 pendentes');
  });

  it('um toque registra a passagem: +1 volta, cartão em laranja, topo das últimas passagens, +1 pendente', async () => {
    const { card, until, firstPass, statusText } = await setup();
    card('27').click();
    await until(() => expect(card('27').getAttribute('aria-label')).toContain('8 voltas'));
    expect(card('27').className).toContain('bg-brand-strong');
    expect(firstPass()).toMatch(/^#27\s*V8\s*1:\d{2}\.\d{3}$/); // volta plausível (~1 min)
    expect(statusText()).toContain('OFFLINE - 15 pendentes');
  });

  it('Penalidade arma o próximo toque; o piloto tocado recebe +10 s e aparece aviso com Desfazer', async () => {
    const { el, card, action, until } = await setup();
    action('Penalidade').click();
    await until(() => expect(el.textContent).toContain('Toque no piloto que recebe a penalidade (+10 s).'));

    card('14').click();
    await until(() => expect(card('14').textContent).toContain('+10 s'));
    expect(card('14').getAttribute('aria-label')).toContain('7 voltas'); // não contou volta
    expect(TestBed.inject(ToastService).toasts()[0]).toMatchObject({
      message: 'Penalidade de +10 s aplicada ao #14',
      action: expect.objectContaining({ label: 'Desfazer' }),
    });
    expect(el.textContent).not.toContain('Toque no piloto que recebe'); // desarmou
  });

  it('Desfazer última anula a última ação sem apagar nada', async () => {
    const { card, action, until } = await setup();
    card('88').click();
    await until(() => expect(card('88').getAttribute('aria-label')).toContain('7 voltas'));
    action('Desfazer última').click();
    await until(() => expect(card('88').getAttribute('aria-label')).toContain('6 voltas'));
  });

  it('Desclassificar marca o cartão como DSQ', async () => {
    const { card, action, stable, until } = await setup();
    action('Desclassificar').click();
    await stable();
    card('31').click();
    await until(() => expect(card('31').textContent).toContain('DSQ'));
    expect(card('31').getAttribute('aria-label')).toContain('desclassificado');
  });

  it('Esc desarma a ação', async () => {
    const { el, action, stable } = await setup();
    action('Desclassificar').click();
    await stable();
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    await stable();
    expect(el.textContent).not.toContain('Toque no piloto que será desclassificado.');
  });

  it('BANDEIRADA muda o estado da prova e o botão fica indisponível', async () => {
    const { el, action, until } = await setup();
    action('BANDEIRADA').click();
    await until(() => expect(el.querySelector('[role="timer"]')?.textContent).toContain('BANDEIRADA'));
    expect(action('BANDEIRADA').disabled).toBe(true);
  });

  it('toque repetido (volta abaixo da mínima) é registrado, mas avisa e marca o cartão', async () => {
    const { card, until } = await setup();
    card('72').click(); // volta normal (~1 min)
    await until(() => expect(card('72').getAttribute('aria-label')).toContain('8 voltas'));
    expect(card('72').textContent).not.toContain('REPETIDO?');

    card('72').click(); // segundo toque logo em seguida: volta de ~0 s
    await until(() => expect(card('72').getAttribute('aria-label')).toContain('9 voltas')); // não descartou
    expect(card('72').textContent).toContain('REPETIDO?');
    expect(card('72').getAttribute('aria-label')).toContain('possível toque repetido');
    const toast = TestBed.inject(ToastService).toasts().at(-1)!;
    expect(toast.tone).toBe('warn');
    expect(toast.message).toMatch(/^Volta de 0:0\d\.\d no #72, abaixo da mínima \(0:45\.000\)\. Toque repetido\?$/);
  });

  it('o Desfazer do aviso de toque repetido anula só a passagem duplicada', async () => {
    const { card, until } = await setup();
    card('19').click();
    await until(() => expect(card('19').getAttribute('aria-label')).toContain('7 voltas'));
    card('19').click();
    await until(() => expect(card('19').getAttribute('aria-label')).toContain('8 voltas'));
    const service = TestBed.inject(ToastService);
    service.runAction(service.toasts().at(-1)!.id);
    await until(() => expect(card('19').getAttribute('aria-label')).toContain('7 voltas'));
    expect(card('19').textContent).not.toContain('REPETIDO?');
  });

  it('ao reconectar, a fila é enviada e o aviso vira ONLINE', async () => {
    const { stable, statusText, until, answerSync } = await setup();
    TestBed.inject(ConnectivityService).simulateOffline.set(false);
    await stable();
    expect(statusText()).toContain('SINCRONIZANDO');
    await until(() => {
      answerSync();
      expect(statusText()).toContain('ONLINE - tudo enviado');
    });
  });

  describe('Sair', () => {
    const sair = (el: HTMLElement) =>
      Array.from(el.querySelectorAll<HTMLButtonElement>('header button')).find((b) => b.textContent?.trim() === 'Sair')!;

    it('com lançamentos pendentes, pede confirmação antes de sair', async () => {
      const { el, stable } = await setup();
      sair(el).click();
      await stable();
      const dialog = el.querySelector('dialog')!;
      expect(dialog.open).toBe(true);
      expect(dialog.textContent).toContain('14 lançamentos ainda não chegaram ao servidor');
      TestBed.inject(HttpTestingController).expectNone(LOGOUT_URL);

      Array.from(dialog.querySelectorAll('button')).find((b) => b.textContent?.includes('Sair mesmo assim'))!.click();
      await stable();
      TestBed.inject(HttpTestingController).expectOne(LOGOUT_URL).flush(null);
      await vi.waitFor(() => expect(TestBed.inject(SessionService).user()).toBeNull());
    });

    it('com tudo enviado, sai direto e volta para o login', async () => {
      const { el, stable, statusText, until, answerSync } = await setup();
      TestBed.inject(ConnectivityService).simulateOffline.set(false);
      await until(() => {
        answerSync();
        expect(statusText()).toContain('ONLINE - tudo enviado');
      });
      const navigate = vi.spyOn(TestBed.inject(Router), 'navigateByUrl');
      sair(el).click();
      await stable();
      expect(el.querySelector('dialog')!.open).toBe(false);
      TestBed.inject(HttpTestingController).expectOne(LOGOUT_URL).flush(null);
      await vi.waitFor(() => expect(navigate).toHaveBeenCalledWith('/entrar'));
    });
  });
  it('bateria sem pacote salvo no aparelho: avisa em pt-BR e oferece voltar para a lista (sem pista)', async () => {
    TestBed.configureTestingModule({
      providers: [
        provideRouter([{ path: 'entrar', children: [] }]),
        provideTestHttp(),
        { provide: ActivatedRoute, useValue: { snapshot: { paramMap: convertToParamMap({ heatId: TEST_HEAT_ID }) } } },
      ],
    });
    await signInAs('TIMEKEEPER');
    const fixture = TestBed.createComponent(TimingBoard);
    const el = fixture.nativeElement as HTMLElement;
    await vi.waitFor(async () => {
      await fixture.whenStable();
      expect(el.textContent).toContain('Esta bateria não está salva neste aparelho');
    });
    expect(el.querySelector('a')?.getAttribute('href')).toBe('/cronometragem');
    expect(el.querySelectorAll('app-pilot-card')).toHaveLength(0);
  });
});
