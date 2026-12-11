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
  beforeEach(() => {
    vi.useFakeTimers();
    localStorage.clear();
    FakeXhr.pending = [];
    FakeEventSource.instances = [];
    vi.stubGlobal('XMLHttpRequest', FakeXhr);
    vi.stubGlobal('EventSource', FakeEventSource);
    document.body.innerHTML = '<div id="tela"></div><button id="cheia" class="hide"></button>';
  });
  afterEach(() => {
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
    expect(document.getElementById('patrocinio')!.textContent).toBe('<b>Óleo</b>');
  });

  it('evento=atual: abre o evento do dia; sem nenhum, diz que não há prova', () => {
    start('?evento=atual');
    take('/api/public/live/current').reply(200, { eventId: null });
    expect(text()).toContain('Nenhuma prova ao vivo agora');
    vi.advanceTimersByTime(30_000);
    take('/api/public/live/current').reply(200, { eventId: TEST_EVENT_ID });
    expect(asked(EVENT)).toBe(true);
  });
});
