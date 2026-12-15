// O texto do arquivo, do jeito que vai para a TV (o `with { loader }` é do build do Angular).
// @ts-expect-error: o TypeScript não conhece o loader de texto para .js.
import source from '../../../../../public/telao.js' with { loader: 'text' };
import { FakeEventSource, TEST_EVENT_ID, enduroDay, liveEvent, liveHeat, liveRow } from '../live.testing';

const TOKEN = 'a'.repeat(43);
const SCREENS = '/api/public/screens';
const EVENT = `/api/public/live/events/${TEST_EVENT_ID}`;

/** XMLHttpRequest de mentira: o teste responde quando quiser. */
class FakeXhr {
  static pending: FakeXhr[] = [];
  readyState = 0;
  status = 0;
  responseText = '';
  method = '';
  url = '';
  headers: Record<string, string> = {};
  onreadystatechange: (() => void) | null = null;
  open(method: string, url: string) {
    this.method = method;
    this.url = url;
  }
  setRequestHeader(name: string, value: string) {
    this.headers[name] = value;
  }
  send() {
    FakeXhr.pending.push(this);
  }
  abort() {
    /* o teste não precisa */
  }
  reply(status: number, body: unknown) {
    this.readyState = 4;
    this.status = status;
    this.responseText = body === null ? '' : JSON.stringify(body);
    this.onreadystatechange?.();
  }
}

/** Tira da fila o pedido desta URL. */
function take(url: string): FakeXhr {
  const index = FakeXhr.pending.findIndex((x) => x.url === url);
  expect(index, `pedido esperado: ${url}; na fila: ${FakeXhr.pending.map((x) => x.url).join(', ')}`).toBeGreaterThanOrEqual(0);
  return FakeXhr.pending.splice(index, 1)[0]!;
}
const asked = (url: string) => FakeXhr.pending.some((x) => x.url === url);
const text = () => document.getElementById('tela')!.textContent!.replace(/\s+/g, ' ').trim();
const cells = () => [...document.querySelectorAll('tbody tr')].map((tr) => [...tr.children].map((td) => td.textContent));

describe('telao.js (telão para qualquer navegador de TV)', () => {
  const listeners: [string, EventListenerOrEventListenerObject][] = [];

  beforeEach(() => {
    // Cada `start()` põe ouvintes no document, que é o mesmo em todos os testes: saem no fim de cada um.
    const add = document.addEventListener.bind(document);
    vi.spyOn(document, 'addEventListener').mockImplementation((type: string, listener: EventListenerOrEventListenerObject) => {
      listeners.push([type, listener]);
      add(type, listener);
    });
    vi.useFakeTimers();
    localStorage.clear();
    FakeXhr.pending = [];
    FakeEventSource.instances = [];
    vi.stubGlobal('XMLHttpRequest', FakeXhr);
    vi.stubGlobal('EventSource', FakeEventSource);
    document.body.innerHTML = '<div id="tela"></div><button id="cheia" class="hide"></button>';
  });
  afterEach(() => {
    for (const [type, listener] of listeners.splice(0)) document.removeEventListener(type, listener);
    vi.restoreAllMocks();
    vi.clearAllTimers();
    vi.useRealTimers();
    vi.unstubAllGlobals();
    document.body.innerHTML = '';
    document.documentElement.removeAttribute('style');
    history.replaceState(null, '', '/');
  });

  /** Executa o arquivo como a TV executa: um script solto na página. */
  function start(search = '') {
    history.replaceState(null, '', `/telao${search}`);
    new Function(source as string)();
  }
  /** Abre direto num evento, já com a resposta do evento. */
  function startBoard(event = liveEvent(), search = '') {
    start(`?evento=${TEST_EVENT_ID}${search}`);
    take(EVENT).reply(200, event);
    vi.advanceTimersByTime(0);
  }

  it('primeira vez: mostra o código; conectada no painel, troca pelo telão', () => {
    start();
    const create = take(SCREENS);
    expect(create.method).toBe('POST');
    create.reply(201, { token: TOKEN, code: '0427', expiresAt: 'x' });
    expect(document.getElementById('codigo')!.textContent).toBe('0427');
    expect(localStorage.getItem('mxpro.telao')).toBe(TOKEN);

    vi.advanceTimersByTime(2000);
    const me = take(`${SCREENS}/me`);
    expect(me.headers['x-screen-token']).toBe(TOKEN);
    me.reply(200, { status: 'PAIRED', name: 'TV', eventId: TEST_EVENT_ID, categoryId: null });
    take(EVENT).reply(200, liveEvent());
    vi.advanceTimersByTime(0);
    take('/api/public/live/heats/h1').reply(200, liveHeat('h1', 1, { rows: [liveRow('27', 1), liveRow('8', 2)] }));

    expect(text()).toContain('AO VIVO • MX2 - Bateria 1');
    expect(text()).toContain('Volta 3/10');
    expect(cells()).toEqual([
      ['1', '27', 'Piloto 27', '3', '1:12.431', '-'],
      ['2', '8', 'Piloto 8', '3', '1:12.431', '+1.2'],
    ]);
  });

  it('desconectada no painel (404): esquece o token e pede um código novo; sem evento, avisa', () => {
    localStorage.setItem('mxpro.telao', TOKEN);
    start();
    take(`${SCREENS}/me`).reply(200, { status: 'PAIRED', name: 'TV do box', eventId: null, categoryId: null });
    expect(text()).toContain('TV do box está conectada, mas sem evento.');
    vi.advanceTimersByTime(10_000);
    take(`${SCREENS}/me`).reply(404, { code: 'SCREEN_NOT_FOUND' });
    expect(localStorage.getItem('mxpro.telao')).toBeNull();
    take(SCREENS).reply(201, { token: TOKEN, code: '1111', expiresAt: 'x' });
    expect(text()).toContain('1111');
  });

  it('sem internet: avisa e tenta de novo; com o telão na tela, uma falha não o tira', () => {
    localStorage.setItem('mxpro.telao', TOKEN);
    start();
    take(`${SCREENS}/me`).reply(0, null);
    expect(text()).toContain('Não foi possível conectar. Tentando de novo…');
    vi.advanceTimersByTime(5000);
    take(`${SCREENS}/me`).reply(200, { status: 'PAIRED', name: 'TV', eventId: TEST_EVENT_ID, categoryId: null });
    take(EVENT).reply(200, liveEvent(null));
    expect(text()).toContain('Aguarde a próxima bateria');
    vi.advanceTimersByTime(10_000);
    take(`${SCREENS}/me`).reply(0, null);
    expect(text()).toContain('Aguarde a próxima bateria');
  });

  it('TV sem EventSource nem localStorage: funciona perguntando à API', () => {
    vi.stubGlobal('EventSource', undefined);
    vi.stubGlobal('localStorage', undefined);
    start();
    take(SCREENS).reply(201, { token: TOKEN, code: '4827', expiresAt: 'x' });
    vi.advanceTimersByTime(2000);
    const me = take(`${SCREENS}/me`);
    expect(me.headers['x-screen-token']).toBe(TOKEN);
    me.reply(200, { status: 'PAIRED', name: 'TV', eventId: TEST_EVENT_ID, categoryId: null });
    take(EVENT).reply(200, liveEvent());
    vi.advanceTimersByTime(0);
    take('/api/public/live/heats/h1').reply(200, liveHeat('h1', 1));
    vi.advanceTimersByTime(3000);
    take('/api/public/live/heats/h1').reply(200, liveHeat('h1', 2, { leaderLaps: 4 }));
    expect(text()).toContain('Volta 4/10');
  });

  it('stream: aplica a volta nova na hora, destaca quem subiu e não fica perguntando a bateria', () => {
    startBoard();
    take('/api/public/live/heats/h1').reply(503, null);
    const stream = FakeEventSource.instances[0]!;
    stream.emit('on-air', { heatId: 'h1' });
    stream.emit('heat', liveHeat('h1', 1, { rows: [liveRow('27', 1), liveRow('8', 2)] }));
    stream.emit('heat', liveHeat('h1', 2, { rows: [liveRow('8', 1), liveRow('27', 2)] }));
    expect(cells()[0]![1]).toBe('8');
    expect(document.querySelector('tr.subiu')!.textContent).toContain('Piloto 8');
    FakeXhr.pending = [];
    vi.advanceTimersByTime(3000);
    expect(document.querySelector('tr.subiu')).toBeNull();
    expect(asked('/api/public/live/heats/h1')).toBe(false);

    stream.fail(); // caiu: volta a perguntar já no próximo ciclo
    vi.advanceTimersByTime(3000);
    expect(asked('/api/public/live/heats/h1')).toBe(true);
  });

  it('mais de 10 pilotos: troca de página a cada 10 s', () => {
    startBoard();
    const rows = Array.from({ length: 12 }, (_, i) => liveRow(String(i + 1), i + 1));
    take('/api/public/live/heats/h1').reply(200, liveHeat('h1', 1, { rows }));
    expect(cells()).toHaveLength(10);
    expect(document.getElementById('paginas')!.textContent).toBe('1/2');
    vi.advanceTimersByTime(10_000);
    expect(cells().map((c) => c[1])).toEqual(['11', '12']);
    vi.advanceTimersByTime(10_000);
    expect(cells()).toHaveLength(10);
  });

  it('categoria fixada (id ou nome curto): mostra só ela, com a última bateria encerrada', () => {
    const summary = { name: 'B', scheduledAt: null, day: null, version: 1, status: 'FINISHED' as const };
    const event = liveEvent('h1', {
      categories: [{ id: 'mx2', name: 'MX2', modality: 'MOTOCROSS' }, { id: 'm35', name: 'Máster 35+', modality: 'MOTOCROSS' }],
      heats: [
        { ...summary, id: 'h1', startedAt: 9, categoryIds: ['mx2'] },
        { ...summary, id: 'h2', startedAt: 5, categoryIds: ['m35'] },
        { ...summary, id: 'h3', startedAt: 7, categoryIds: ['m35'] },
      ],
    });
    startBoard(event, '&categoria=master-35');
    const heat = liveHeat('h3', 1, { finished: true });
    heat.categories[0] = { ...heat.categories[0]!, categoryId: 'm35', categoryName: 'Máster 35+' };
    take('/api/public/live/heats/h3').reply(200, heat);
    expect(text()).toContain('Máster 35+ - Bateria 1');
    expect(text()).toContain('BANDEIRADA');
  });

  it('Enduro: especiais, penalidade, total e diferença', () => {
    startBoard(liveEvent(null, { categories: [{ id: 'end', name: 'Elite', modality: 'ENDURO' }] }));
    take(`${EVENT}/categories/end/day`).reply(200, enduroDay());
    expect(text()).toContain('Elite - Enduro');
    expect(text()).toContain('PROVISÓRIO');
    expect(cells()).toEqual([
      ['1', '7', 'Ana Souza', '1:00.000', '1:01.500', '-', '2:01.500', '-'],
      ['2', '9', 'Bia Lima', '1:02.000', '1:04.000', '+30 s', '2:36.000', '+34.5'],
      ['NC', '11', 'Caio Reis', '1:03.000', '-', '-', '-', '-'],
    ]);
  });

  it('marca e patrocinadores vêm da API; logo que não carrega vira o nome; nada é interpretado como HTML', () => {
    startBoard(liveEvent(null, { sponsors: [{ name: '<b>Óleo</b>', logoUrl: '/logo.webp' }] }));
    take('/api/settings/branding').reply(200, { brandName: 'TRILHA SUL', brandNameAccent: 'TRILHA', primaryColor: '#1C7ED6', logoUrl: null });
    expect(text()).toContain('TRILHA SUL');
    expect(document.getElementById('topo')!.style.background).toContain('28, 126, 214');
    document.querySelector<HTMLImageElement>('#patrocinio img')!.onerror!(new Event('error'));
    // Duas metades iguais no letreiro: o nome aparece nas duas.
    expect([...document.querySelectorAll('#letreiro > div')].map((d) => d.textContent)).toEqual(['<b>Óleo</b>', '<b>Óleo</b>']);
  });

  it('letreiro: repete os logos até preencher a faixa, com velocidade constante, e não recomeça quando a tela é redesenhada', () => {
    document.documentElement.style.fontSize = '';
    vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockImplementation(function (this: HTMLElement) {
      return this.id === 'patrocinio' ? 1000 : 400;
    });
    startBoard(liveEvent('h1', { sponsors: [{ name: 'A', logoUrl: '/a.png' }] }));
    const image = document.querySelector<HTMLImageElement>('#letreiro img')!;
    Object.defineProperty(image, 'naturalWidth', { value: 800 });
    Object.defineProperty(image, 'naturalHeight', { value: 100 });
    image.onload!(new Event('load'));
    // 8 vezes mais largo que alto: metade da altura.
    expect(image.style.height).toBe('0.675rem');
    const track = document.getElementById('letreiro')!;
    expect(track.children).toHaveLength(6); // 1000 ÷ 400 → 3 por metade
    const rem = parseFloat(document.documentElement.style.fontSize);
    expect(parseFloat(track.style.animationDuration)).toBeCloseTo(1200 / rem, 1);

    const before = text();
    take('/api/public/live/heats/h1').reply(200, liveHeat('h1', 1, { rows: [liveRow('27', 1)] }));
    expect(text()).not.toBe(before);
    expect(document.getElementById('letreiro')).toBe(track);
    expect(track.children).toHaveLength(6);
  });

  it('evento=atual: abre o evento do dia; sem nenhum, diz que não há prova', () => {
    start('?evento=atual');
    take('/api/public/live/current').reply(200, { eventId: null });
    expect(text()).toContain('Nenhuma prova ao vivo agora');
    vi.advanceTimersByTime(30_000);
    take('/api/public/live/current').reply(200, { eventId: TEST_EVENT_ID });
    expect(asked(EVENT)).toBe(true);
  });

  describe('música de fundo (ADR 0015)', () => {
    const ME = `${SCREENS}/me`;
    const A = { id: 'a', url: 'https://musicas.test/a.mp3' };
    const B = { id: 'b', url: 'https://musicas.test/b.mp3' };
    const C = { id: 'c', url: 'https://musicas.test/c.mp3' };
    const OTHER_EVENT = '019a8f00-0000-7000-8000-0000000009ff';
    const named = (name: string) => Object.assign(new Error(name), { name });

    let play: ReturnType<typeof vi.fn<() => unknown>>;
    let pause: ReturnType<typeof vi.fn<() => void>>;

    beforeEach(() => {
      // O ambiente de teste não toca áudio: o teste faz o papel do navegador e dispara os eventos.
      play = vi.fn<() => unknown>(() => Promise.resolve());
      pause = vi.fn<() => void>();
      vi.spyOn(HTMLMediaElement.prototype, 'play').mockImplementation(play as () => Promise<void>);
      vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(pause);
    });
    const audio = () => document.querySelector('audio')!;
    const fire = (name: string) => audio().dispatchEvent(new Event(name));
    const key = () => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
    const settled = async () => {
      for (let i = 0; i < 5; i++) await Promise.resolve();
    };
    const paired = (music?: { volume: number; tracks: { id: string; url: string }[] }, eventId = TEST_EVENT_ID, categoryId: string | null = null) => ({
      status: 'PAIRED',
      name: 'TV',
      eventId,
      categoryId,
      ...(music ? { music } : {}),
    });

    /** TV já conectada, com o ranking na tela. */
    function startPaired(music?: { volume: number; tracks: { id: string; url: string }[] }) {
      localStorage.setItem('mxpro.telao', TOKEN);
      start();
      take(ME).reply(200, paired(music));
      take(EVENT).reply(200, liveEvent());
      vi.advanceTimersByTime(0);
      take('/api/public/live/heats/h1').reply(200, liveHeat('h1', 1, { rows: [liveRow('27', 1)] }));
      expect(cells()).toHaveLength(1);
    }
    /** Próxima pergunta da TV (10 s depois): devolve a situação do som que ela mandou. */
    function poll(state: unknown, status = 200) {
      vi.advanceTimersByTime(10_000);
      const me = take(ME);
      me.reply(status, state);
      return me.headers['x-screen-sound'];
    }
    /** A música anda: o tempo muda a cada verificação. */
    function advancePlaying(ms: number) {
      for (let t = 0; t < ms; t += 1000) {
        audio().currentTime += 1;
        vi.advanceTimersByTime(1000);
      }
    }

    it('na tela do código, pede o OK; depois de liberar, confirma', () => {
      start();
      take(SCREENS).reply(201, { token: TOKEN, code: '0427', expiresAt: 'x' });
      expect(text()).toContain('Para ter música, aperte OK no controle.');
      key();
      expect(play).toHaveBeenCalledTimes(1);
      expect(audio().src).toContain('data:audio/wav');
      expect(text()).not.toContain('Som liberado.');
      fire('playing');
      expect(text()).toContain('Som liberado.');
      expect(text()).toContain('0427');
    });

    it('toca na ordem, no volume do painel, e recomeça no fim', () => {
      startPaired({ volume: 35, tracks: [A, B] });
      expect(audio().src).toBe(A.url);
      expect(audio().volume).toBeCloseTo(0.35);
      expect(audio().controls).toBe(false);
      fire('ended');
      expect(audio().src).toBe(B.url);
      fire('ended');
      expect(audio().src).toBe(A.url);
      expect(play).toHaveBeenCalledTimes(3);
    });

    it('uma música só: toca de novo ao terminar', () => {
      startPaired({ volume: 60, tracks: [A] });
      fire('ended');
      expect(audio().src).toBe(A.url);
      expect(play).toHaveBeenCalledTimes(2);
    });

    it('troca de categoria e de evento não interrompe', () => {
      const music = { volume: 60, tracks: [A, B] };
      startPaired(music);
      const element = audio();
      poll(paired(music, TEST_EVENT_ID, 'cat-x'));
      element.currentTime = 10;
      poll(paired(music, OTHER_EVENT));
      expect(audio()).toBe(element);
      expect(element.isConnected).toBe(true);
      expect(play).toHaveBeenCalledTimes(1);
      expect(pause).not.toHaveBeenCalled();
    });

    it('desligada no painel: pausa; ligada de novo: continua de onde parou', () => {
      const music = { volume: 60, tracks: [A, B] };
      startPaired(music);
      audio().currentTime = 42;
      poll(paired());
      expect(pause).toHaveBeenCalledTimes(1);
      expect(poll(paired(music))).toBeUndefined();
      expect(audio().src).toBe(A.url);
      expect(audio().currentTime).toBe(42);
      expect(play).toHaveBeenCalledTimes(2);
    });

    it('volume novo vale sem recomeçar a música', () => {
      startPaired({ volume: 60, tracks: [A] });
      poll(paired({ volume: 10, tracks: [A] }));
      expect(audio().volume).toBeCloseTo(0.1);
      expect(play).toHaveBeenCalledTimes(1);
    });

    it('sem internet: não pausa', () => {
      startPaired({ volume: 60, tracks: [A, B] });
      poll(null, 0);
      expect(pause).not.toHaveBeenCalled();
      expect(cells()).toHaveLength(1);
    });

    it('TV desconectada no painel ou sem evento: para a música', () => {
      startPaired({ volume: 60, tracks: [A, B] });
      poll({ code: 'SCREEN_NOT_FOUND' }, 404);
      expect(pause).toHaveBeenCalledTimes(1);
    });

    it('música removida enquanto toca: termina e vai para a que ocupou o lugar dela', () => {
      startPaired({ volume: 60, tracks: [A, B, C] });
      fire('ended');
      expect(audio().src).toBe(B.url);
      poll(paired({ volume: 60, tracks: [A, C] }));
      expect(audio().src).toBe(B.url);
      fire('ended');
      expect(audio().src).toBe(C.url);
      // A última removida: volta para a primeira.
      poll(paired({ volume: 60, tracks: [A] }));
      fire('ended');
      expect(audio().src).toBe(A.url);
    });

    it('navegador bloqueou: o ranking não mostra nada, o painel fica sabendo e uma tecla libera', async () => {
      play.mockImplementation(() => Promise.reject(named('NotAllowedError')));
      const music = { volume: 60, tracks: [A, B] };
      startPaired(music);
      const ranking = text();
      await settled();
      expect(text()).toBe(ranking);
      expect(text()).not.toMatch(/som|música/i);
      vi.advanceTimersByTime(9000);
      expect(audio().src).toBe(A.url); // bloqueada não conta como parada
      vi.advanceTimersByTime(1000);
      const me = take(ME);
      expect(me.headers['x-screen-sound']).toBe('blocked');
      me.reply(200, paired(music));

      play.mockImplementation(() => Promise.resolve());
      key();
      fire('playing');
      await settled();
      expect(audio().src).toBe(A.url);
      expect(poll(paired(music))).toBe('playing');
    });

    it('navegador antigo, sem resposta do play: percebe o bloqueio porque continua parado', () => {
      play.mockImplementation(() => undefined);
      startPaired({ volume: 60, tracks: [A] });
      expect(audio().paused).toBe(true);
      expect(poll(paired({ volume: 60, tracks: [A] }))).toBe('blocked');
    });

    it('troca rápida de música (AbortError) não é bloqueio', async () => {
      play.mockImplementation(() => Promise.reject(named('AbortError')));
      startPaired({ volume: 60, tracks: [A] });
      await settled();
      expect(poll(paired({ volume: 60, tracks: [A] }))).toBe('playing');
    });

    it('música com erro: pula; todas com erro: avisa o painel e tenta de novo em 30 s', () => {
      const music = { volume: 60, tracks: [A, B] };
      startPaired(music);
      fire('error');
      expect(audio().src).toBe(B.url);
      fire('error');
      const calls = play.mock.calls.length;
      expect(poll(paired(music))).toBe('error');
      vi.advanceTimersByTime(19_000);
      expect(play).toHaveBeenCalledTimes(calls);
      vi.advanceTimersByTime(1000);
      expect(play).toHaveBeenCalledTimes(calls + 1);
    });

    it('20 s sem avançar: pula; avançando, não pula', () => {
      startPaired({ volume: 60, tracks: [A, B] });
      advancePlaying(40_000);
      expect(audio().src).toBe(A.url);
      vi.advanceTimersByTime(26_000);
      expect(audio().src).toBe(B.url);
    });

    it('erros espaçados não somam: só para quando todas falham em seguida', () => {
      const music = { volume: 60, tracks: [A, B] };
      startPaired(music);
      fire('error'); // A falhou, B toca
      advancePlaying(10_000);
      fire('error'); // B falhou, mas tinha tocado
      expect(audio().src).toBe(A.url);
    });

    it('TV sem áudio, ou play que explode: o ranking aparece igual', () => {
      play.mockImplementation(() => {
        throw new Error('sem suporte');
      });
      startPaired({ volume: 60, tracks: [A, B] });
      expect(poll(paired({ volume: 60, tracks: [A, B] }))).toBe('error');
      expect(text()).toContain('Piloto 27');
    });

    it.each([
      ['volume', () => vi.spyOn(HTMLMediaElement.prototype, 'volume', 'set')],
      ['src', () => vi.spyOn(HTMLMediaElement.prototype, 'src', 'set')],
    ])('áudio pela metade (%s explode): a TV continua obedecendo ao painel', (_name, spy) => {
      spy().mockImplementation(() => {
        throw new Error('sem suporte');
      });
      const music = { volume: 60, tracks: [A] };
      startPaired(music);
      expect(poll(paired(music))).toBe('error');
      expect(poll(paired(music))).toBe('error');
      expect(text()).toContain('Piloto 27');
    });

    it('pausa que explode: a TV continua obedecendo ao painel', () => {
      pause.mockImplementation(() => {
        throw new Error('sem suporte');
      });
      startPaired({ volume: 60, tracks: [A] });
      poll(paired());
      poll(paired());
      expect(text()).toContain('Piloto 27');
    });

    it('removida a única música: ela termina e para; música nova toca', () => {
      startPaired({ volume: 60, tracks: [A] });
      poll(paired({ volume: 60, tracks: [] }));
      expect(pause).not.toHaveBeenCalled();
      fire('ended');
      expect(play).toHaveBeenCalledTimes(1);
      poll(paired({ volume: 60, tracks: [B] }));
      expect(audio().src).toBe(B.url);
      expect(play).toHaveBeenCalledTimes(2);
    });

    it('navegador que nem cria o áudio: o ranking aparece igual', () => {
      const original = document.createElement.bind(document);
      vi.spyOn(document, 'createElement').mockImplementation(((tag: string) => {
        if (tag === 'audio') throw new Error('sem suporte');
        return original(tag);
      }) as typeof document.createElement);
      startPaired({ volume: 60, tracks: [A] });
      key();
      expect(poll(paired({ volume: 60, tracks: [A] }))).toBe('error');
      expect(text()).toContain('Piloto 27');
    });

    it('aberto direto num evento (?evento=): sem som e sem aviso', () => {
      startBoard();
      key();
      expect(document.querySelector('audio')).toBeNull();
      expect(text()).not.toMatch(/música/i);
    });
  });
});
