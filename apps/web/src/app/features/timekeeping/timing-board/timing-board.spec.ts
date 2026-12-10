import { HttpTestingController } from '@angular/common/http/testing';
import { type WritableSignal, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, Router, type Routes, convertToParamMap, provideRouter } from '@angular/router';
import { guestOnly } from '../../../core/auth/auth.guards';
import Dexie from 'dexie';
import { provideTestHttp, signInAs } from '../../../core/auth/session.testing';
import { LOGOUT_URL, SessionService } from '../../../core/auth/session.service';
import { ConnectivityService } from '../../../core/connectivity/connectivity.service';
import { AppUpdate } from '../../../core/pwa/app-update.service';
import { ToastOutlet } from '../../../shared/ui/toast/toast-outlet';
import { ToastService } from '../../../shared/ui/toast/toast.service';
import { ClockSync } from '../storage/clock-sync.service';
import { TIMING_DB_NAME } from '../storage/timing-db';
import { TimingStore } from '../storage/timing-store.service';
import { TEST_HEAT_ID, buildTestPack, localEvent, regId } from '../timing.testing';
import type { HeatPackDto } from '@mxpro/shared';
import { TimingOutbox } from '../timing-outbox.service';
import { TimingSession } from '../timing-session.service';
import type { LocalTimingEvent } from '../storage/timing-db';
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
interface SeedOptions {
  /** Falso = bateria ainda não largou (sem HEAT_START nem passagens). */
  started?: boolean;
  pack?: HeatPackDto;
  /** Eventos extras (ex.: de outro aparelho), gravados já sincronizados. */
  extra?: (now: number) => LocalTimingEvent[];
}

async function seedHeat(store: TimingStore, now: number, options: SeedOptions = {}): Promise<void> {
  await store.savePack(options.pack ?? buildTestPack());
  if (options.started === false) return;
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
  events.push(...(options.extra?.(now) ?? []));
  for (const e of events) await store.add(e);
}

/**
 * Os botões da faixa de avisos ignoram o toque por 500 ms depois de a faixa mudar (TapGuard). Para tocar neles
 * sem esperar de verdade, o relógio (Date.now) "anda" `ms` à frente. Devolve a função que desfaz o spy.
 */
function clockAhead(ms: number): () => void {
  const realNow = Date.now.bind(Date);
  const spy = vi.spyOn(Date, 'now').mockImplementation(() => realNow() + ms);
  return () => spy.mockRestore();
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

  async function setup(options: SeedOptions & { routes?: Routes } = {}) {
    // A tela tem o botão Sair: precisa do HttpClient (falso) e do roteador; a bateria vem do endereço.
    TestBed.configureTestingModule({
      providers: [
        provideRouter(options.routes ?? [{ path: 'entrar', children: [] }]),
        provideTestHttp(),
        { provide: ActivatedRoute, useValue: { snapshot: { paramMap: convertToParamMap({ heatId: TEST_HEAT_ID }) } } },
      ],
    });
    await signInAs('TIMEKEEPER');
    await seedHeat(TestBed.inject(TimingStore), TestBed.inject(ClockSync).now(), options);
    // Sem rede: a tela de pista precisa operar assim (os testes de reconexão ligam a rede de volta).
    TestBed.inject(ConnectivityService).simulateOffline.set(true);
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
    await until(() => expect(el.querySelectorAll('app-pilot-card').length).toBeGreaterThanOrEqual(8));
    const session = fixture.debugElement.injector.get(TimingSession);
    const outbox = fixture.debugElement.injector.get(TimingOutbox);
    const button = (label: string) =>
      Array.from(el.querySelectorAll<HTMLButtonElement>('button')).find((b) => b.textContent?.includes(label))!;
    return { fixture, el, stable, until, card, action, statusText, firstPass, answerSync, session, outbox, button };
  }

  it('abre como no PDF: 8 pilotos, relógio da bateria e OFFLINE com 14 pendentes', async () => {
    const { el, statusText } = await setup();
    expect(el.querySelectorAll('app-pilot-card')).toHaveLength(8);
    expect(el.querySelector('h1')?.textContent).toContain('BATERIA 1 • MX2');
    expect(el.querySelector('[role="timer"]')?.textContent).toMatch(/0?8:[345]\d/);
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

  it('categoria sem penalidade padrão (0): Penalidade fica indisponível e nada é gravado', async () => {
    const { action, session } = await setup({ pack: buildTestPack({ defaultPenaltyMs: 0 }) });
    expect(action('Penalidade').disabled).toBe(true);
    expect(await session.applyPenalty(regId('14'))).toBeUndefined(); // nem pela sessão: o servidor recusaria
    expect(session.events().some((e) => e.type === 'PENALTY')).toBe(false);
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

  describe('avisos rápidos (toasts) na faixa reservada, nunca por cima dos cartões', () => {
    /** Toca duas vezes seguidas no mesmo cartão: a 2ª volta fica abaixo da mínima e gera o aviso com Desfazer. */
    async function repeatedTap(ctx: Awaited<ReturnType<typeof setup>>, n: string, laps: [string, string]) {
      ctx.card(n).click();
      await ctx.until(() => expect(ctx.card(n).getAttribute('aria-label')).toContain(laps[0]));
      ctx.card(n).click();
      await ctx.until(() => expect(ctx.card(n).getAttribute('aria-label')).toContain(laps[1]));
    }
    const undoIn = (root: Element) =>
      Array.from(root.querySelectorAll<HTMLButtonElement>('[data-toast] button')).find((b) => b.textContent?.trim() === 'Desfazer')!;

    it('toque repetido: o aviso aparece DENTRO da faixa, com Desfazer; o outlet global fica vazio enquanto a tela está aberta', async () => {
      const ctx = await setup();
      const outlet = TestBed.createComponent(ToastOutlet);
      const outletEl = outlet.nativeElement as HTMLElement;
      await repeatedTap(ctx, '72', ['8 voltas', '9 voltas']);
      const strip = ctx.el.querySelector('[data-notices]')!;
      await ctx.until(() => expect(strip.querySelector('[data-toast]')).not.toBeNull());
      const toast = strip.querySelector('[data-toast]')!;
      expect(toast.textContent).toMatch(/Volta de 0:0\d\.\d no #72, abaixo da mínima \(0:45\.000\)\. Toque repetido\?/);
      expect(undoIn(strip)).toBeTruthy();
      // fora da área dos cartões, e não flutuando
      expect(ctx.el.querySelector('main')!.contains(toast)).toBe(false);
      expect(toast.className).not.toMatch(/\b(fixed|absolute|shadow-float)\b/);
      // um anúncio só para o leitor de tela: a região aria-live da faixa; a do outlet continua na página, vazia
      expect(strip.querySelector('[data-toasts]')!.getAttribute('aria-live')).toBe('polite');
      await outlet.whenStable();
      expect(outletEl.querySelector('[aria-live]')).not.toBeNull();
      expect(outletEl.querySelector('ui-toast-card')).toBeNull();
      outlet.destroy();
    });

    it('ao sair da tela, os avisos dela fecham (nada é anunciado de novo, nenhum Desfazer sobra) e o outlet volta a funcionar', async () => {
      const ctx = await setup();
      const outlet = TestBed.createComponent(ToastOutlet);
      const outletEl = outlet.nativeElement as HTMLElement;
      const toasts = TestBed.inject(ToastService);
      await repeatedTap(ctx, '72', ['8 voltas', '9 voltas']);
      await ctx.until(() => expect(toasts.toasts().some((t) => t.action)).toBe(true));
      ctx.fixture.destroy();
      expect(toasts.toasts()).toHaveLength(0); // o Desfazer da pista não sobrevive à saída
      await outlet.whenStable();
      expect(outletEl.querySelector('ui-toast-card')).toBeNull();
      toasts.show('Inscrição salva'); // aviso de outra tela: flutua normalmente
      await outlet.whenStable();
      expect(outletEl.querySelectorAll('ui-toast-card')).toHaveLength(1);
      outlet.destroy();
    });

    it('bateria não salva no aparelho (sem faixa): os toasts voltam para o outlet global', async () => {
      TestBed.configureTestingModule({
        providers: [
          provideRouter([{ path: 'entrar', children: [] }]),
          provideTestHttp(),
          { provide: ActivatedRoute, useValue: { snapshot: { paramMap: convertToParamMap({ heatId: TEST_HEAT_ID }) } } },
        ],
      });
      await signInAs('TIMEKEEPER');
      const fixture = TestBed.createComponent(TimingBoard); // nada salvo no IndexedDB
      const outlet = TestBed.createComponent(ToastOutlet);
      const toasts = TestBed.inject(ToastService);
      expect(toasts.hostedLocally()).toBe(true); // enquanto abre, a pista é a anfitriã
      await vi.waitFor(async () => {
        await fixture.whenStable();
        expect((fixture.nativeElement as HTMLElement).textContent).toContain('Esta bateria não está salva neste aparelho');
      });
      expect(toasts.hostedLocally()).toBe(false);
      toasts.show('Conecte-se para baixar a bateria');
      await outlet.whenStable();
      expect((outlet.nativeElement as HTMLElement).querySelectorAll('ui-toast-card')).toHaveLength(1);
      outlet.destroy();
    });

    it('Desfazer do aviso dentro da faixa desfaz a passagem repetida', async () => {
      const ctx = await setup();
      await repeatedTap(ctx, '19', ['7 voltas', '8 voltas']);
      const strip = ctx.el.querySelector('[data-notices]')!;
      await ctx.until(() => expect(strip.querySelector('[data-toast]')).not.toBeNull());
      const restore = clockAhead(600); // passou a trava da faixa
      try {
        undoIn(strip).click();
        await ctx.until(() => expect(ctx.card('19').getAttribute('aria-label')).toContain('7 voltas'));
        expect(ctx.card('19').textContent).not.toContain('REPETIDO?');
        await ctx.until(() => expect(strip.querySelector('[data-toast]')).toBeNull());
      } finally {
        restore();
      }
    });

    it('trava: logo depois de a faixa mudar, o toque no Desfazer/✕ de um aviso é ignorado; 500 ms depois vale', async () => {
      const ctx = await setup();
      const toasts = TestBed.inject(ToastService);
      const run = vi.fn();
      toasts.show('Penalidade de +10 s aplicada ao #05', { action: { label: 'Desfazer', run } });
      const strip = ctx.el.querySelector('[data-notices]')!;
      await ctx.until(() => expect(strip.querySelector('[data-toast]')).not.toBeNull());
      // relógio controlado: a faixa acabou de mudar (o aviso entrou) às 1 000 000 ms
      let now = 1_000_000;
      const spy = vi.spyOn(Date, 'now').mockImplementation(() => now);
      try {
        toasts.show('Bandeirada registrada'); // chega outro aviso embaixo do dedo
        await ctx.until(() => expect(strip.querySelectorAll('[data-toast]')).toHaveLength(2));
        now += 499;
        undoIn(strip).click();
        Array.from(strip.querySelectorAll<HTMLButtonElement>('[aria-label="Fechar aviso"]'))[0].click();
        expect(run).not.toHaveBeenCalled();
        expect(toasts.toasts()).toHaveLength(2);
        now += 1;
        undoIn(strip).click();
        expect(run).toHaveBeenCalledOnce();
      } finally {
        spy.mockRestore();
      }
    });

    it('ordem estável: o aviso novo entra NO FIM (os de cima não mudam de lugar); cada toast conta no "+N avisos abaixo"', async () => {
      const ctx = await setup();
      const toasts = TestBed.inject(ToastService);
      toasts.show('Penalidade de +10 s aplicada ao #05');
      const strip = ctx.el.querySelector<HTMLElement>('[data-notices]')!;
      await ctx.until(() => expect(strip.querySelectorAll('[data-toast]')).toHaveLength(1));
      const first = strip.querySelector('[data-toast]');
      toasts.show('Bandeirada registrada');
      await ctx.until(() => expect(strip.querySelectorAll('[data-toast]')).toHaveLength(2));
      const shown = Array.from(strip.querySelectorAll('[data-toast]'));
      expect(shown[0]).toBe(first); // o mesmo elemento, no mesmo lugar
      expect(shown[1].textContent).toContain('Bandeirada registrada');
      // jsdom não faz layout: cada toast tem 40 px e a faixa mostra 48 px (1 toast)
      const define = (target: object, values: Record<string, number>) =>
        Object.entries(values).forEach(([k, v]) => Object.defineProperty(target, k, { value: v, configurable: true }));
      shown.forEach((n, i) => define(n, { offsetTop: 4 + i * 48, offsetHeight: 40 }));
      define(strip, { clientHeight: 48, scrollHeight: 96, scrollTop: 0 });
      strip.dispatchEvent(new Event('scroll'));
      const more = ctx.el.querySelector('[data-notices-more]')!;
      await ctx.until(() => expect(more.getAttribute('aria-label')).toBe('+1 aviso abaixo'));
      expect(more.classList.contains('invisible')).toBe(false);
    });

    it('aviso novo fora da vista: a faixa rola até ele, a não ser que o cronometrista tenha rolado a faixa há pouco', async () => {
      const ctx = await setup();
      const toasts = TestBed.inject(ToastService);
      const strip = ctx.el.querySelector<HTMLElement>('[data-notices]')!;
      const scrollTo = vi.fn();
      Object.defineProperty(strip, 'scrollTo', { value: scrollTo, configurable: true });
      // jsdom não faz layout: a faixa mostra 48 px; todo toast novo fica em 100–140 px (fora da vista)
      Object.defineProperty(strip, 'clientHeight', { value: 48, configurable: true });
      const placeToasts = () =>
        strip.querySelectorAll('[data-toast]').forEach((n) => {
          Object.defineProperty(n, 'offsetTop', { value: 100, configurable: true });
          Object.defineProperty(n, 'offsetHeight', { value: 40, configurable: true });
        });
      const realQuery = strip.querySelector.bind(strip);
      vi.spyOn(strip, 'querySelector').mockImplementation((sel: string) => {
        placeToasts();
        return realQuery(sel);
      });

      // relógio controlado (Date.now): distingue a rolagem do código da rolagem feita à mão
      let now = 1_000_000;
      const clock = vi.spyOn(Date, 'now').mockImplementation(() => now);
      try {
        toasts.show('Penalidade de +10 s aplicada ao #05');
        await ctx.until(() => expect(scrollTo).toHaveBeenCalledWith({ top: 92 })); // 100 + 40 − 48

        scrollTo.mockClear();
        now += 1_000;
        strip.dispatchEvent(new Event('scroll')); // o cronometrista rolou a faixa à mão
        now += 500;
        toasts.show('Bandeirada registrada');
        await ctx.until(() => expect(strip.querySelectorAll('[data-toast]')).toHaveLength(2));
        await ctx.stable();
        expect(scrollTo).not.toHaveBeenCalled(); // não rola contra o cronometrista

        now += 3_000; // passou o tempo: volta a rolar sozinha até o aviso novo
        toasts.show('#05 desclassificado');
        await ctx.until(() => expect(scrollTo).toHaveBeenCalledWith({ top: 92 }));
      } finally {
        clock.mockRestore();
      }
    });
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

    it('com lançamentos pendentes, bloqueia a saída e avisa (nada é enviado ao servidor)', async () => {
      const { el, stable } = await setup();
      sair(el).click();
      await stable();
      TestBed.inject(HttpTestingController).expectNone(LOGOUT_URL);
      expect(TestBed.inject(ToastService).toasts().at(-1)).toMatchObject({
        tone: 'warn',
        message: 'Há 14 lançamentos ainda não enviados. Espere a sincronização antes de sair.',
      });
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
      TestBed.inject(HttpTestingController).expectOne(LOGOUT_URL).flush(null);
      await vi.waitFor(() => expect(navigate).toHaveBeenCalledWith('/entrar'));
    });
    it('pendentes só de OUTRA pessoa não bloqueiam: sai (eles ficam no aparelho para quem lançou)', async () => {
      const other = '019a0000-0000-7000-8000-0000000000ff';
      const { el, stable, until, answerSync, session } = await setup({
        extra: (now) => [localEvent({ registrationId: regId('27'), createdById: other, deviceTimestamp: now - 1_000 })],
      });
      TestBed.inject(ConnectivityService).simulateOffline.set(false);
      await until(() => {
        answerSync();
        expect(session.events().filter((e) => e.syncState === 'PENDING').map((e) => e.createdById)).toEqual([other]);
      });
      sair(el).click();
      await stable();
      TestBed.inject(HttpTestingController).expectOne(LOGOUT_URL).flush(null);
    });
  });

  describe('largada', () => {
    it('antes da largada: botão LARGADA no lugar do relógio e cartões desabilitados', async () => {
      const { el, card, button } = await setup({ started: false });
      expect(button('LARGADA')).toBeTruthy();
      expect(el.querySelector('[role="timer"]')).toBeNull();
      expect(card('27').disabled).toBe(true);
    });

    it('LARGADA grava HEAT_START: aparece o relógio e os cartões liberam; toque duplo não duplica', async () => {
      const { el, card, button, session, until } = await setup({ started: false });
      const largada = button('LARGADA');
      largada.click();
      largada.click();
      await until(() => expect(el.querySelector('[role="timer"]')).not.toBeNull());
      expect(card('27').disabled).toBe(false);
      expect(session.events().filter((e) => e.type === 'HEAT_START')).toHaveLength(1);
    });

    it('largada também lançada em outro aparelho: aviso âmbar com a diferença', async () => {
      const { el, until } = await setup({
        extra: (now) => [
          localEvent({ type: 'HEAT_START', deviceId: 'tablet-2', deviceTimestamp: now - ELAPSED_MS + 2_500, payload: { configVersionIds: [] }, syncState: 'SYNCED', origin: 'REMOTE' }),
        ],
      });
      await until(() => expect(el.textContent).toContain('Largada também registrada em outro aparelho (diferença de 2,5 s)'));
    });
  });

  describe('piloto fora da lista', () => {
    const digits = (el: HTMLElement, text: string) => {
      for (const d of text) {
        Array.from(el.querySelectorAll<HTMLButtonElement>('app-off-list-keypad button')).find((b) => b.textContent?.trim() === d)!.click();
      }
    };

    it('teclado numérico: digita o nº e cria o cartão "(fora da lista)" com a passagem', async () => {
      const { el, button, card, stable, until, session } = await setup();
      button('Piloto fora da lista').click();
      await stable();
      digits(el, '99');
      await stable();
      expect(el.querySelector('app-off-list-keypad output')?.textContent?.trim()).toBe('#99');
      button('Registrar passagem').click();
      await until(() => expect(card('99')).toBeTruthy());
      expect(card('99').textContent).toContain('(fora da lista)');
      expect(session.events().some((e) => e.type === 'LAP_PASS' && e.payload.raceNumber === '99')).toBe(true);
      expect(el.querySelector('app-off-list-keypad')).toBeNull(); // fechou
    });

    it('foco: ao abrir vai para o teclado (1º dígito); ao fechar (Cancelar, Registrar ou Esc) volta para "Piloto fora da lista"', async () => {
      const { el, button, stable, until } = await setup();
      const keypadButton = (label: string) =>
        Array.from(el.querySelectorAll<HTMLButtonElement>('app-off-list-keypad button')).find((b) => b.textContent?.trim() === label)!;
      document.body.appendChild(el); // foco só existe em elemento dentro do documento
      try {
        button('Piloto fora da lista').click();
        await until(() => expect(document.activeElement).toBe(keypadButton('1')));
        keypadButton('Cancelar').click();
        await until(() => expect(document.activeElement).toBe(button('Piloto fora da lista')));

        button('Piloto fora da lista').click();
        await stable();
        digits(el, '99');
        await stable();
        keypadButton('Registrar passagem').click();
        await until(() => expect(document.activeElement).toBe(button('Piloto fora da lista')));

        button('Piloto fora da lista').click();
        await until(() => expect(document.activeElement).toBe(keypadButton('1')));
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
        await until(() => expect(el.querySelector('app-off-list-keypad')).toBeNull());
        expect(document.activeElement).toBe(button('Piloto fora da lista'));
      } finally {
        el.remove();
      }
    });

    it('sem número digitado o botão de registrar fica desabilitado; Apagar corrige', async () => {
      const { el, button, stable } = await setup();
      button('Piloto fora da lista').click();
      await stable();
      expect(button('Registrar passagem').disabled).toBe(true);
      digits(el, '7');
      await stable();
      expect(button('Registrar passagem').disabled).toBe(false);
      button('Apagar').click();
      await stable();
      expect(button('Registrar passagem').disabled).toBe(true);
    });

    it('nº que já está na bateria vai para o cartão do piloto, sem criar provisório', async () => {
      const { el, button, card, stable, until } = await setup();
      button('Piloto fora da lista').click();
      await stable();
      digits(el, '27');
      await stable();
      button('Registrar passagem').click();
      await until(() => expect(card('27').getAttribute('aria-label')).toContain('8 voltas'));
      expect(el.querySelectorAll('app-pilot-card')).toHaveLength(8);
    });
  });

  describe('avisos do cabeçalho', () => {
    it('versão nova do app: aviso na faixa de avisos com "Atualizar"; nunca recarrega sozinha', async () => {
      const updateAvailable = signal(false);
      const apply = vi.fn(async () => undefined);
      TestBed.overrideProvider(AppUpdate, { useValue: { updateAvailable, apply } });
      const { el, button, stable, until } = await setup();
      expect(el.textContent).not.toContain('Nova versão disponível');

      updateAvailable.set(true);
      await until(() => expect(el.querySelector('[data-app-update]')).not.toBeNull());
      const notice = el.querySelector('[data-app-update]')!;
      expect(notice.textContent).toContain('Nova versão disponível — atualize entre baterias');
      expect(el.querySelector('[data-notices]')!.contains(notice)).toBe(true); // faixa fixa: cartões não mexem
      expect(apply).not.toHaveBeenCalled();

      button('Atualizar').click();
      await stable();
      expect(apply).toHaveBeenCalledTimes(1);
    });

    it('Relógio não sincronizado enquanto o servidor não respondeu', async () => {
      const { el, until } = await setup();
      await until(() => expect(el.querySelector('header')?.textContent).toContain('Relógio não sincronizado'));
    });

    it('recusados: botão vermelho "N recusados" abre a lista com o motivo', async () => {
      const { el, session, button, stable, until } = await setup();
      const ids = session.events().filter((e) => e.type === 'LAP_PASS').slice(0, 2).map((e) => e.id);
      session.markRejected([
        { id: ids[0], code: 'NOT_IN_HEAT' },
        { id: ids[1], code: 'WRONG_HEAT' },
      ]);
      await until(() => expect(button('2 recusados')).toBeTruthy());
      expect(button('2 recusados').className).toContain('danger');
      button('2 recusados').click();
      await stable();
      const list = el.querySelector('[aria-label="Lançamentos recusados"]')!.textContent!;
      expect(list).toContain('piloto não está nesta bateria');
      expect(list).toContain('outra bateria');
    });

    it('lançamentos de outra pessoa aguardam ela entrar', async () => {
      const { el, outbox, until } = await setup();
      (outbox as unknown as { _waitingForUser: WritableSignal<unknown> })._waitingForUser.set({ name: 'Carlos Lima', count: 3 });
      await until(() => expect(el.querySelector('[data-notices]')?.textContent).toContain('3 lançamentos aguardando Carlos Lima entrar para sincronizar'));
    });

    it('sessão vencida: "Entre de novo" leva MESMO ao login (guard guestOnly real), com retorno para a bateria, mesmo com pendentes', async () => {
      const { el, outbox, until, button } = await setup({ routes: [{ path: 'entrar', canMatch: [guestOnly], children: [] }] });
      (outbox as unknown as { _needsLogin: WritableSignal<boolean> })._needsLogin.set(true);
      await until(() => expect(el.textContent).toContain('Entre de novo para sincronizar'));
      expect(outbox.pendingCount()).toBeGreaterThan(0); // a fila fica no IndexedDB: sair da tela não perde nada
      button('Entre de novo para sincronizar').click();
      const router = TestBed.inject(Router);
      await vi.waitFor(() => expect(decodeURIComponent(router.url)).toBe(`/entrar?voltar=/cronometragem/${TEST_HEAT_ID}`));
      expect(TestBed.inject(SessionService).user()).toBeNull();
    });

    it('erros de envio por bateria aparecem uma vez por bateria', async () => {
      const { el, outbox, until } = await setup();
      (outbox as unknown as { _syncErrors: WritableSignal<unknown> })._syncErrors.set([
        { heatId: 'b1', code: 'HEAT_NOT_FOUND' },
        { heatId: 'b1', code: 'HTTP_400' },
        { heatId: 'b2', code: 'HEAT_NOT_FOUND' },
      ]);
      await until(() => expect(el.querySelectorAll('[data-sync-error]')).toHaveLength(2));
    });

    it('erro de envio em pt-BR, sem código técnico; código desconhecido vira mensagem genérica', async () => {
      const { el, outbox, until, session } = await setup();
      (outbox as unknown as { _syncErrors: WritableSignal<unknown> })._syncErrors.set([
        { heatId: session.heat().id, code: 'HEAT_NOT_FOUND' },
        { heatId: 'b2', code: 'HTTP_418' },
      ]);
      await until(() => expect(el.querySelectorAll('[data-sync-error]')).toHaveLength(2));
      const [mine, other] = Array.from(el.querySelectorAll('[data-sync-error]')).map((e) => e.textContent!.replace(/\s+/g, ' ').trim());
      expect(mine).toBe(
        'O servidor recusou o envio desta bateria: a bateria não existe mais no servidor (pode ter sido apagada). Os lançamentos continuam salvos neste aparelho.',
      );
      expect(other).toBe('O servidor recusou o envio de outra bateria: erro inesperado do servidor. Os lançamentos continuam salvos neste aparelho.');
      expect(el.textContent).not.toMatch(/HEAT_NOT_FOUND|HTTP_418/);
    });

    it('aviso do servidor (CONFIG_CHANGED) aparece depois do envio', async () => {
      const { el, stable, until } = await setup();
      TestBed.inject(ConnectivityService).simulateOffline.set(false);
      await stable();
      await until(() => {
        for (const req of TestBed.inject(HttpTestingController).match((r) => r.url.startsWith('/api/timekeeping/'))) {
          if (req.request.method === 'POST') {
            const ids = (req.request.body as { events: { id: string }[] }).events.map((e) => e.id);
            req.flush({
              accepted: ids,
              rejected: [],
              warnings: [{ code: 'CONFIG_CHANGED', message: 'As regras da prova mudaram depois da largada.' }],
              serverNow: Date.now(),
            });
          } else req.flush({ events: [], nextCursor: null, serverNow: Date.now() });
        }
        expect(el.textContent).toContain('As regras da prova mudaram depois da largada.');
      });
    });

    it('categorias com regras de término diferentes: avisa', async () => {
      const base = buildTestPack();
      const pack: HeatPackDto = {
        ...base,
        categories: [
          base.categories[0],
          { ...base.categories[0], eventCategoryId: 'outra', name: 'MX1', config: { ...base.categories[0].config, finish: { type: 'FIXED_LAPS', laps: 5 } } },
        ],
      };
      const { el, until } = await setup({ pack });
      await until(() => expect(el.textContent).toContain('As categorias desta bateria têm regras de término diferentes'));
    });

    it('gravação recusada pelo aparelho: erro fixo vermelho e a passagem não aparece', async () => {
      const { el, card, until } = await setup();
      vi.spyOn(TestBed.inject(TimingStore), 'add').mockRejectedValue(new Error('QuotaExceededError'));
      card('27').click();
      await until(() =>
        expect(el.querySelector('[role="alert"]')?.textContent).toContain('Não foi possível salvar no aparelho. Os toques não estão sendo registrados.'),
      );
      expect(card('27').getAttribute('aria-label')).toContain('7 voltas');
    });

    it('toque sem usuário/bateria pronta não some em silêncio: mensagem clara', async () => {
      const { el, session, until } = await setup();
      (session as unknown as { _notReady: WritableSignal<boolean> })._notReady.set(true);
      await until(() => expect(el.textContent).toContain('O toque não foi registrado'));
    });
  });

  describe('duplicata provável entre aparelhos', () => {
    it('marca REPETIDO? no cartão e oferece Desfazer na passagem mais nova', async () => {
      // Relógio parado: "acabou de aparecer" não pode depender da velocidade da máquina (no CI, mais de 500 ms
      // passavam entre a faixa aparecer e o clique, e a trava já tinha liberado o toque).
      const frozenAt = Date.now();
      const freeze = vi.spyOn(Date, 'now').mockReturnValue(frozenAt);
      onTestFinished(() => freeze.mockRestore());
      const { el, card, until, stable } = await setup({
        // 27 já tem passagem ~62 s atrás deste aparelho; outro aparelho lançou 1 s depois.
        extra: (now) => [localEvent({ registrationId: regId('27'), deviceId: 'tablet-2', deviceTimestamp: now - 61_000, syncState: 'SYNCED', origin: 'REMOTE' })],
      });
      await until(() => expect(card('27').textContent).toContain('REPETIDO?'));
      expect(card('27').getAttribute('aria-label')).toContain('8 voltas');
      const undo = Array.from(el.querySelectorAll<HTMLButtonElement>('[data-duplicate] button')).find((b) => b.textContent?.includes('Desfazer'))!;
      expect(undo).toBeTruthy();
      undo.click(); // acabou de aparecer na faixa: a trava ignora o toque
      await stable();
      expect(card('27').getAttribute('aria-label')).toContain('8 voltas');
      freeze.mockReturnValue(frozenAt + 600); // passada a trava
      undo.click();
      await until(() => expect(card('27').getAttribute('aria-label')).toContain('7 voltas'));
      expect(card('27').textContent).not.toContain('REPETIDO?');
    });
  });

  describe('beforeunload', () => {
    const fire = () => {
      const event = new Event('beforeunload', { cancelable: true });
      window.dispatchEvent(event);
      return event.defaultPrevented;
    };

    it('com pendentes, pede confirmação ao fechar a aba', async () => {
      await setup();
      expect(fire()).toBe(true);
    });

    it('sem pendentes, não atrapalha', async () => {
      const { stable, statusText, until, answerSync } = await setup();
      TestBed.inject(ConnectivityService).simulateOffline.set(false);
      await stable();
      await until(() => {
        answerSync();
        expect(statusText()).toContain('ONLINE - tudo enviado');
      });
      expect(fire()).toBe(false);
    });
  });

  describe('correções da revisão', () => {
    it('fora da lista: grava o horário do toque em "Piloto fora da lista", não o do "Registrar"', async () => {
      const { el, button, stable, until, session } = await setup();
      const clock = TestBed.inject(ClockSync);
      const openedAround = clock.now();
      button('Piloto fora da lista').click();
      await stable();
      await new Promise((r) => setTimeout(r, 200)); // cronometrista digitando com luva
      for (const d of '99') {
        Array.from(el.querySelectorAll<HTMLButtonElement>('app-off-list-keypad button')).find((b) => b.textContent?.trim() === d)!.click();
      }
      await stable();
      const confirmedAt = clock.now();
      button('Registrar passagem').click();
      await until(() => expect(session.events().some((e) => e.payload.raceNumber === '99')).toBe(true));
      const ts = session.events().find((e) => e.payload.raceNumber === '99')!.deviceTimestamp;
      expect(ts).toBeGreaterThanOrEqual(openedAround);
      expect(confirmedAt - ts).toBeGreaterThanOrEqual(150);
    });

    it('teclado aberto não bloqueia os cartões: um toque no cartão ainda registra', async () => {
      const { el, button, card, stable, until } = await setup();
      button('Piloto fora da lista').click();
      await stable();
      card('27').click();
      await until(() => expect(card('27').getAttribute('aria-label')).toContain('8 voltas'));
      expect(el.querySelector('app-off-list-keypad')).not.toBeNull();
      // sem cortina de tela cheia por cima dos cartões
      expect(el.querySelector('app-off-list-keypad .inset-0')).toBeNull();
    });

    it('faixa de avisos cheia: indicador "+N avisos abaixo" numa vaga própria, fora da área que rola (nunca cobre um botão)', async () => {
      const { el, outbox, until } = await setup();
      (outbox as unknown as { _syncErrors: WritableSignal<unknown> })._syncErrors.set([
        { heatId: 'b1', code: 'HEAT_NOT_FOUND' },
        { heatId: 'b2', code: 'HEAT_NOT_FOUND' },
        { heatId: 'b3', code: 'HEAT_NOT_FOUND' },
      ]);
      await until(() => expect(el.querySelectorAll('[data-sync-error]')).toHaveLength(3));
      const band = el.querySelector('[data-band]')!;
      const strip = el.querySelector<HTMLElement>('[data-notices]')!;
      const more = el.querySelector('[data-notices-more]')!;
      expect(band.className.split(/\s+/)).toEqual(expect.arrayContaining(['h-24', 'tall:h-12', 'roomy:h-24'])); // altura fixa (Ruling K/L)
      // a vaga existe sempre (invisível com 0): a largura da área dos avisos nunca muda
      expect(strip.contains(more)).toBe(false);
      expect(band.querySelector('[data-notices-slot]')!.contains(more)).toBe(true);
      expect(more.classList.contains('invisible')).toBe(true);
      // jsdom não faz layout: cada aviso tem 48 px e a faixa mostra 96 px (2 avisos).
      const define = (target: object, values: Record<string, number>) =>
        Object.entries(values).forEach(([k, v]) => Object.defineProperty(target, k, { value: v, configurable: true }));
      el.querySelectorAll('[data-sync-error]').forEach((n, i) => define(n, { offsetTop: i * 48, offsetHeight: 48 }));
      define(strip, { clientHeight: 96, scrollHeight: 144, scrollTop: 0 });
      strip.dispatchEvent(new Event('scroll'));
      await until(() => expect(more.getAttribute('aria-label')).toBe('+1 aviso abaixo'));
      expect(more.classList.contains('invisible')).toBe(false);
      // celular: vaga estreita só com "+N"; o texto inteiro aparece na tela larga e vai sempre no aria-label
      const slot = band.querySelector('[data-notices-slot]')!;
      expect(slot.className.split(/\s+/)).toEqual(expect.arrayContaining(['w-16', 'tall:w-28']));
      const [short, full] = Array.from(more.querySelectorAll('span'));
      expect(short.textContent?.trim()).toBe('+1');
      expect(short.className).toContain('tall:hidden');
      expect(full.textContent?.trim()).toBe('+1 aviso abaixo');
      expect(full.className.split(/\s+/)).toEqual(expect.arrayContaining(['hidden', 'tall:inline']));
      define(strip, { scrollTop: 48 }); // rolou até o fim
      strip.dispatchEvent(new Event('scroll'));
      await until(() => expect(more.classList.contains('invisible')).toBe(true));
    });

    it('avisos ficam numa faixa reservada de altura fixa: vazia ou cheia, os cartões não mexem nem são cobertos', async () => {
      const empty = await setup();
      const bandEmpty = empty.el.querySelector('[data-band]')!;
      expect(bandEmpty.className.split(/\s+/)).toEqual(expect.arrayContaining(['h-24', 'tall:h-12', 'shrink-0']));
      expect(bandEmpty.className).not.toContain('fixed');
      TestBed.resetTestingModule();
      await Dexie.delete(TIMING_DB_NAME);
      const { el, until } = await setup({
        extra: (now) => [localEvent({ registrationId: regId('27'), deviceId: 'tablet-2', deviceTimestamp: now - 61_000, syncState: 'SYNCED', origin: 'REMOTE' })],
      });
      await until(() => expect(el.querySelector('[data-duplicate]')).not.toBeNull());
      const band = el.querySelector('[data-band]')!;
      expect(el.querySelector('[data-notices]')!.className).toContain('overflow-y-auto');
      expect(band.contains(el.querySelector('[data-duplicate]'))).toBe(true);
      // na ordem do documento, antes dos cartões (dentro do bloco grudado de avisos, que vem logo antes do <main>)
      expect(band.parentElement!.nextElementSibling!.tagName).toBe('MAIN');
    });

    it('recusados, "aguardando..." e "Entre de novo" ficam na faixa, não no cabeçalho (o cabeçalho não cresce)', async () => {
      const { el, session, outbox, button, until } = await setup();
      const ids = session.events().filter((e) => e.type === 'LAP_PASS').slice(0, 2).map((e) => e.id);
      session.markRejected([
        { id: ids[0], code: 'NOT_IN_HEAT' },
        { id: ids[1], code: 'WRONG_HEAT' },
      ]);
      (outbox as unknown as { _waitingForUser: WritableSignal<unknown> })._waitingForUser.set({ name: 'Carlos Lima', count: 3 });
      (outbox as unknown as { _needsLogin: WritableSignal<boolean> })._needsLogin.set(true);
      await until(() => expect(button('2 recusados')).toBeTruthy());
      const strip = el.querySelector('[data-notices]')!;
      const header = el.querySelector('header')!;
      for (const sel of ['[data-rejected]', '[data-waiting]', '[data-needs-login]']) {
        await until(() => expect(strip.querySelector(sel)).not.toBeNull());
        expect(header.contains(strip.querySelector(sel))).toBe(false);
      }
      expect(strip.contains(button('2 recusados'))).toBe(true);
      // tela larga a partir de lg: cabeçalho de altura fixa, nome cortado, avisos de conexão sem quebrar
      // tela larga e baixa: cabeçalho de altura fixa (2 linhas entre 768 e 1023 px, 1 linha a partir de lg),
      // com espaço para o botão LARGADA de 64 px antes da largada (nada cortado)
      expect(header.className.split(/\s+/)).toEqual(expect.arrayContaining(['tall:h-30', 'tall:lg:h-20', 'tall:overflow-hidden', 'roomy:h-auto']));
      expect(el.querySelector('[data-timekeeper]')!.className).toContain('truncate');
    });

    it('erro de gravação fica fora da faixa rolável (nunca escondido por outros avisos)', async () => {
      const { el, card, until } = await setup();
      vi.spyOn(TestBed.inject(TimingStore), 'add').mockRejectedValue(new Error('QuotaExceededError'));
      card('27').click();
      await until(() => expect(el.querySelector('[role="alert"]')).not.toBeNull());
      expect(el.querySelector('[data-notices]')!.contains(el.querySelector('[role="alert"]'))).toBe(false);
    });

    it('teclado aberto ocupa espaço próprio no layout: fora da área que rola, sem posição fixa, sem padding chutado', async () => {
      const { el, button, stable, until } = await setup();
      const scroll = el.querySelector('[data-scroll]')!;
      const main = el.querySelector('main')!;
      button('Piloto fora da lista').click();
      await until(() => expect(el.querySelector('app-off-list-keypad')).not.toBeNull());
      const keypad = el.querySelector('app-off-list-keypad')!;
      expect(scroll.contains(keypad)).toBe(false);
      expect(keypad.parentElement).toBe(scroll.parentElement); // irmão da área que rola: só ela encolhe
      expect(keypad.querySelector('.fixed')).toBeNull();
      expect(keypad.className).not.toContain('fixed');
      expect(main.className).not.toMatch(/pb-96/);
      button('Cancelar').click();
      await stable();
      expect(el.querySelector('app-off-list-keypad')).toBeNull();
    });

    describe('cabe no celular (retrato e deitado) com teclado aberto', () => {
      const tokens = (e: Element) => e.className.split(/\s+/);

      it('no celular, o cabeçalho rola junto com os cartões', async () => {
        const { el } = await setup();
        const scroll = el.querySelector('[data-scroll]')!;
        // celular: um só contêiner rola cabeçalho + avisos + cartões; no tablet alto (`tall:`) ele some (contents)
        expect(tokens(scroll)).toEqual(expect.arrayContaining(['overflow-y-auto', 'min-h-44', 'tall:contents']));
        expect(scroll.contains(el.querySelector('header'))).toBe(true);
        expect(scroll.contains(el.querySelector('[data-notices]'))).toBe(true);
        const main = el.querySelector('main')!;
        expect(scroll.contains(main)).toBe(true);
        // o <main> só rola sozinho no tablet alto, e lá tem altura mínima (uma fileira de cartões)
        expect(tokens(main)).not.toContain('overflow-y-auto');
        expect(tokens(main)).toEqual(expect.arrayContaining(['tall:overflow-y-auto', 'tall:min-h-44']));
      });

      it('erros vermelhos e faixa de avisos ficam grudados no topo (um bloco sticky) enquanto cabeçalho e cartões rolam', async () => {
        const { el, card, until } = await setup();
        vi.spyOn(TestBed.inject(TimingStore), 'add').mockRejectedValue(new Error('QuotaExceededError'));
        card('27').click(); // a gravação falha: erro fixo vermelho
        await until(() => expect(el.querySelector('[role="alert"]')).not.toBeNull());
        const block = el.querySelector('[data-sticky-notices]')!;
        // fundo opaco e z acima dos cartões; no `tall:` o bloco some (contents) e nada muda lá
        expect(tokens(block)).toEqual(expect.arrayContaining(['sticky', 'top-0', 'z-20', 'bg-canvas', 'tall:contents']));
        const fixed = el.querySelector('[data-fixed-alerts]')!;
        expect(fixed.contains(el.querySelector('[role="alert"]'))).toBe(true);
        expect(block.contains(fixed)).toBe(true);
        expect(block.contains(el.querySelector('[data-band]'))).toBe(true);
        expect(block.contains(el.querySelector('header'))).toBe(false);
        expect(block.contains(el.querySelector('main'))).toBe(false);
        // no fluxo (não flutua por cima dos cartões): dentro da área que rola, antes do <main>
        expect(el.querySelector('[data-scroll]')!.contains(block)).toBe(true);
        expect(block.nextElementSibling).toBe(el.querySelector('main'));
        expect(tokens(el.querySelector('[data-scroll]')!)).toContain('scroll-pt-28');
      });

      it('ação armada aparece POR CIMA da faixa de avisos (caixa de altura fixa): armar não empurra os cartões', async () => {
        const { el, action, button, stable } = await setup();
        action('Penalidade').click();
        await stable();
        const armed = el.querySelector('[data-armed]')!;
        expect(armed.textContent).toContain('Toque no piloto que recebe a penalidade');
        expect(el.querySelector('[data-band]')!.contains(armed)).toBe(true);
        expect(tokens(armed)).toEqual(expect.arrayContaining(['absolute', 'inset-0']));
        expect(el.querySelector('[data-fixed-alerts]')!.contains(armed)).toBe(false);
        button('Cancelar').click();
        await stable();
        expect(el.querySelector('[data-armed]')).toBeNull();
      });

      it('a barra de ações fica fora da área que rola e nunca é empurrada para fora da tela', async () => {
        const { el } = await setup();
        const footer = el.querySelector('footer')!;
        const region = el.querySelector('[data-scroll]')!.parentElement!;
        expect(region.contains(footer)).toBe(false);
        expect(region.nextElementSibling).toBe(footer);
        // a região do meio é que cede espaço (min-h-0) e, no pior caso, rola inteira
        expect(tokens(region)).toEqual(expect.arrayContaining(['min-h-0', 'flex-1', 'overflow-y-auto']));
        // deitado: o teclado vai para o lado dos cartões, não para baixo
        expect(region.className).toContain('landscape:grid-cols-');
        expect(tokens(footer)).toContain('shrink-0');
      });

      it('tela larga e baixa: faixa de uma linha, cabeçalho compacto e folga no fim; celular h-24; `roomy:` como antes', async () => {
        const { el } = await setup();
        const band = el.querySelector('[data-band]')!;
        // celular de pé: h-24 (toast quebrado em linhas cabe com o Desfazer); larga e baixa: h-12; roomy: h-24
        expect(tokens(band)).toEqual(expect.arrayContaining(['h-24', 'tall:h-12', 'roomy:h-24', 'shrink-0']));
        const main = el.querySelector('main')!;
        // folga no fim = altura de um botão de pista (64 px): a última fileira não fica rente à barra de ações
        expect(tokens(main)).toEqual(expect.arrayContaining(['pt-4', 'pb-16', 'roomy:p-6']));
        const header = el.querySelector('header')!;
        expect(tokens(header)).toEqual(expect.arrayContaining(['py-2', 'roomy:py-3', 'roomy:grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)]']));
        expect(tokens(el.querySelector('[role="timer"] p')!)).toEqual(expect.arrayContaining(['text-4xl', 'roomy:text-6xl']));
        expect(tokens(el.querySelector('footer')!)).toEqual(expect.arrayContaining(['p-2', 'roomy:py-4']));
      });
    });

    it('desfazer a largada depois de uma passagem avisa o motivo', async () => {
      const { card, button, session, until } = await setup({ started: false });
      button('LARGADA').click();
      await until(() => expect(session.started()).toBe(true));
      const startToast = TestBed.inject(ToastService).toasts().at(-1)!;
      card('27').click();
      await until(() => expect(card('27').getAttribute('aria-label')).toContain('1 voltas'));
      TestBed.inject(ToastService).runAction(startToast.id);
      await until(() =>
        expect(TestBed.inject(ToastService).toasts().at(-1)).toMatchObject({
          tone: 'warn',
          message: 'A largada não pode ser desfeita depois da primeira passagem.',
        }),
      );
      expect(session.started()).toBe(true);
    });

    it('Desfazer do aviso da largada volta ao botão LARGADA e desabilita os cartões', async () => {
      const { el, card, button, session, until } = await setup({ started: false });
      button('LARGADA').click();
      await until(() => expect(session.started()).toBe(true));
      const toasts = TestBed.inject(ToastService);
      toasts.runAction(toasts.toasts().at(-1)!.id);
      await until(() => expect(session.started()).toBe(false));
      expect(button('LARGADA')).toBeTruthy();
      expect(el.querySelector('[role="timer"]')).toBeNull();
      expect(card('27').disabled).toBe(true);
    });

    it('desfazer a largada depois de uma passagem é recusado', async () => {
      const { card, button, session, until } = await setup({ started: false });
      button('LARGADA').click();
      await until(() => expect(session.started()).toBe(true));
      const startId = session.events().find((e) => e.type === 'HEAT_START')!.id;
      card('27').click();
      await until(() => expect(card('27').getAttribute('aria-label')).toContain('1 voltas'));
      expect(await session.undo(startId)).toBeUndefined();
      expect(session.started()).toBe(true);
      expect(session.events().some((e) => e.type === 'UNDO')).toBe(false);
    });
  });

  describe('tela sempre acesa (Wake Lock)', () => {
    afterEach(() => Reflect.deleteProperty(navigator, 'wakeLock'));
    const stubWakeLock = (request: ReturnType<typeof vi.fn>) =>
      Object.defineProperty(navigator, 'wakeLock', { value: { request }, configurable: true });

    it('pede a tela acesa ao abrir a bateria, pede de novo ao voltar a ficar visível e solta ao sair', async () => {
      const release = vi.fn().mockResolvedValue(undefined);
      const request = vi.fn().mockResolvedValue({ release });
      stubWakeLock(request);
      const { fixture } = await setup();
      await vi.waitFor(() => expect(request).toHaveBeenCalledWith('screen'));
      document.dispatchEvent(new Event('visibilitychange')); // jsdom: visibilityState === 'visible'
      await vi.waitFor(() => expect(request).toHaveBeenCalledTimes(2));
      fixture.destroy();
      await vi.waitFor(() => expect(release).toHaveBeenCalled());
    });

    it('navegador recusa a tela acesa: segue funcionando, sem aviso', async () => {
      const request = vi.fn().mockRejectedValue(new DOMException('negado', 'NotAllowedError'));
      stubWakeLock(request);
      const { card, until, el } = await setup();
      await vi.waitFor(() => expect(request).toHaveBeenCalled());
      card('27').click();
      await until(() => expect(card('27').getAttribute('aria-label')).toContain('8 voltas'));
      expect(el.querySelector('[role="alert"]')).toBeNull();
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
