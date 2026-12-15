import { HttpTestingController } from '@angular/common/http/testing';
import { type ComponentFixture, TestBed } from '@angular/core/testing';
import { MAX_MUSIC_BYTES, type MusicLibraryDto, type MusicTrackDto } from '@mxpro/shared';
import { provideTestHttp, signInAs } from '../../../../core/auth/session.testing';
import { SessionService } from '../../../../core/auth/session.service';
import { ToastService } from '../../../../shared/ui/toast/toast.service';
import { settle } from '../../events/events.testing';
import { MUSIC_URL } from '../music-api';
import { UPLOAD_FILE, uploadFile } from '../upload-file';
import { MusicLibrary } from './music-library';

const track = (id: string, title: string): MusicTrackDto => ({ id, title, sizeBytes: 4_000_000, url: `https://musicas.test/${id}.mp3` });
const A = track('a', 'Abertura');
const B = track('b', 'Rock');

const mp3 = (name: string, size = 10) => {
  const file = new File(['x'], name, { type: 'audio/mpeg' });
  Object.defineProperty(file, 'size', { value: size });
  return file;
};

describe('MusicLibrary (Músicas do telão)', () => {
  let http: HttpTestingController;
  let fixture: ComponentFixture<MusicLibrary>;
  let el: HTMLElement;
  let upload: ReturnType<typeof vi.fn<typeof uploadFile>>;
  let changed: number;

  beforeAll(() => {
    HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) {
      this.open = true;
    };
    HTMLDialogElement.prototype.close ??= function (this: HTMLDialogElement) {
      this.open = false;
      this.dispatchEvent(new Event('close'));
    };
  });

  async function load(library: MusicLibraryDto = { configured: true, tracks: [A, B] }) {
    upload = vi.fn<typeof uploadFile>(() => Promise.resolve());
    TestBed.configureTestingModule({ providers: [provideTestHttp(), { provide: UPLOAD_FILE, useValue: upload }] });
    http = TestBed.inject(HttpTestingController);
    await signInAs('ORGANIZER');
    fixture = TestBed.createComponent(MusicLibrary);
    changed = 0;
    fixture.componentInstance.changed.subscribe(() => changed++);
    el = fixture.nativeElement as HTMLElement;
    fixture.detectChanges();
    await flushLibrary(library);
  }
  async function flushLibrary(library: MusicLibraryDto) {
    await settle();
    TestBed.tick();
    http.expectOne((r) => r.method === 'GET' && r.url === MUSIC_URL).flush(library);
    await step();
  }
  async function step() {
    await settle();
    await fixture.whenStable();
  }
  afterEach(() => {
    fixture?.destroy();
    http.verify();
  });

  const text = () => el.textContent!.replace(/\s+/g, ' ').trim();
  const titles = () => Array.from(el.querySelectorAll<HTMLInputElement>('li input')).map((i) => i.value);
  const byLabel = (label: string) => el.querySelector<HTMLButtonElement>(`[aria-label="${label}"]`)!;
  const toasts = () => TestBed.inject(ToastService).toasts().map((t) => t.message);
  const errors = () => Array.from(el.querySelectorAll('[role="alert"] li')).map((e) => e.textContent!.replace(/\s+/g, ' ').trim());
  const expectCall = (method: string, path: string) => http.expectOne((r) => r.method === method && r.url === `${MUSIC_URL}${path}`);

  async function pick(...files: File[]) {
    const input = el.querySelector<HTMLInputElement>('input[type="file"]')!;
    Object.defineProperty(input, 'files', { value: files, configurable: true });
    input.dispatchEvent(new Event('change'));
    await step();
  }

  it('lista as músicas com o aviso de direitos autorais', async () => {
    await load();
    expect(titles()).toEqual(['Abertura', 'Rock']);
    expect(el.querySelector('audio')!.getAttribute('preload')).toBe('none');
    expect(text()).toContain('Tocar música em evento público pode exigir pagamento ao ECAD. A responsabilidade é do organizador.');
  });

  it('sem armazenamento: avisa e não oferece envio', async () => {
    await load({ configured: false, tracks: [] });
    expect(text()).toContain('Falta configurar o armazenamento de músicas no servidor.');
    expect(el.querySelector('input[type="file"]')).toBeNull();
  });

  it('envia um arquivo por vez: reserva, manda e confirma', async () => {
    await load({ configured: true, tracks: [] });
    const [one, two] = [mp3('Um.mp3', 100), mp3('Dois.mp3', 200)];
    await pick(one, two);
    const first = expectCall('POST', '/tracks');
    expect(first.request.body).toEqual({ fileName: 'Um.mp3', sizeBytes: 100 });
    expect(text()).toContain('Enviando 1 de 2: Um.mp3');
    first.flush({ id: 'a', uploadUrl: 'https://envio.test/a' });
    await step();
    expect(upload).toHaveBeenCalledWith('https://envio.test/a', one, expect.any(Function));
    expectCall('POST', '/tracks/a/confirm').flush(track('a', 'Um'));
    await step();
    expect(titles()).toEqual(['Um']);
    expect(changed).toBe(1);

    expectCall('POST', '/tracks').flush({ id: 'b', uploadUrl: 'https://envio.test/b' });
    await step();
    expectCall('POST', '/tracks/b/confirm').flush(track('b', 'Dois'));
    await step();
    expect(titles()).toEqual(['Um', 'Dois']);
    expect(text()).not.toContain('Enviando');
    expect(errors()).toEqual([]);
  });

  it('mostra o progresso do envio', async () => {
    await load();
    let report!: (percent: number) => void;
    let finish!: () => void;
    upload.mockImplementation((_url, _file, onProgress) => {
      report = onProgress;
      return new Promise((resolve) => (finish = resolve));
    });
    await pick(mp3('Um.mp3'));
    expectCall('POST', '/tracks').flush({ id: 'c', uploadUrl: 'u' });
    await step();
    report(40);
    await step();
    expect(text()).toContain('40%');
    finish();
    await step();
    expectCall('POST', '/tracks/c/confirm').flush(track('c', 'Um'));
    await step();
  });

  it('falha em um arquivo: diz qual, libera a vaga, segue com os outros e mantém a pessoa logada', async () => {
    await load({ configured: true, tracks: [] });
    upload.mockRejectedValueOnce(new Error('HTTP 401'));
    await pick(mp3('Ruim.mp3'), mp3('Boa.mp3'));
    expectCall('POST', '/tracks').flush({ id: 'a', uploadUrl: 'u1' });
    await step();
    expectCall('DELETE', '/tracks/a').flush(null, { status: 204, statusText: 'No Content' });
    await step();
    expect(errors()).toEqual(['Ruim.mp3: o envio falhou. Verifique a internet e tente de novo.']);
    expectCall('POST', '/tracks').flush({ id: 'b', uploadUrl: 'u2' });
    await step();
    expectCall('POST', '/tracks/b/confirm').flush(track('b', 'Boa'));
    await step();
    expect(titles()).toEqual(['Boa']);
    expect(TestBed.inject(SessionService).isAuthenticated()).toBe(true);
  });

  it('recusado pela API: mostra o motivo com o nome do arquivo', async () => {
    await load();
    await pick(mp3('Falsa.mp3'));
    expectCall('POST', '/tracks').flush({ id: 'c', uploadUrl: 'u' });
    await step();
    expectCall('POST', '/tracks/c/confirm').flush(
      { code: 'INVALID_MUSIC', message: 'Este arquivo não é um MP3 válido de até 15 MB.' },
      { status: 400, statusText: 'Bad Request' },
    );
    await step();
    expectCall('DELETE', '/tracks/c').flush({ code: 'MUSIC_NOT_FOUND', message: 'x' }, { status: 404, statusText: 'Not Found' });
    await step();
    expect(errors()).toEqual(['Falsa.mp3: Este arquivo não é um MP3 válido de até 15 MB.']);
  });

  it('outro formato e arquivo grande demais nem chegam à API', async () => {
    await load();
    await pick(mp3('som.wav'), mp3('longa.mp3', MAX_MUSIC_BYTES + 1));
    expect(errors()).toEqual(['som.wav: Envie um arquivo MP3.', 'longa.mp3: A música passa de 15 MB.']);
  });

  it('com 30 músicas, o envio fica desativado', async () => {
    await load({ configured: true, tracks: Array.from({ length: 30 }, (_, i) => track(`t${i}`, `M${i}`)) });
    const button = Array.from(el.querySelectorAll('button')).find((b) => b.textContent?.includes('Enviar músicas'))!;
    expect(button.disabled).toBe(true);
    expect(text()).toContain('30 de 30');
  });

  it('muda a ordem; se a lista mudou no servidor, recarrega', async () => {
    await load();
    expect(byLabel('Subir Abertura').disabled).toBe(true);
    byLabel('Subir Rock').click();
    await settle();
    const put = expectCall('PUT', '/order');
    expect(put.request.body).toEqual({ trackIds: ['b', 'a'] });
    put.flush({ configured: true, tracks: [B, A] });
    await step();
    expect(titles()).toEqual(['Rock', 'Abertura']);

    byLabel('Descer Rock').click();
    await settle();
    expectCall('PUT', '/order').flush({ code: 'MUSIC_LIST_CHANGED', message: 'A lista de músicas mudou. Confira e ordene de novo.' }, { status: 409, statusText: 'Conflict' });
    await flushLibrary({ configured: true, tracks: [B] });
    expect(titles()).toEqual(['Rock']);
    expect(toasts()).toContain('A lista de músicas mudou. Confira e ordene de novo.');
  });

  it('renomeia ao sair do campo; com erro, volta o título anterior', async () => {
    await load();
    const input = el.querySelector<HTMLInputElement>('li input')!;
    const rename = async (value: string) => {
      input.value = value;
      input.dispatchEvent(new Event('change'));
      await settle();
    };
    await rename('Hino');
    const patch = expectCall('PATCH', '/tracks/a');
    expect(patch.request.body).toEqual({ title: 'Hino' });
    patch.flush({ ...A, title: 'Hino' });
    await step();
    expect(titles()[0]).toBe('Hino');
    await rename('Outro');
    expectCall('PATCH', '/tracks/a').flush({}, { status: 500, statusText: 'Erro' });
    await flushLibrary({ configured: true, tracks: [{ ...A, title: 'Hino' }, B] });
    expect(titles()[0]).toBe('Hino');
    await rename('   ');
    expect(titles()[0]).toBe('Hino');
  });

  it('remove depois de confirmar', async () => {
    await load();
    byLabel('Remover Rock').click();
    await step();
    const dialog = el.querySelector('dialog')!;
    expect(dialog.open).toBe(true);
    expect(dialog.textContent).toContain('Remover Rock?');
    dialog.querySelector('form')!.dispatchEvent(new Event('submit'));
    await settle();
    expectCall('DELETE', '/tracks/b').flush(null, { status: 204, statusText: 'No Content' });
    await step();
    expect(titles()).toEqual(['Abertura']);
    expect(changed).toBe(1);
  });
});

describe('uploadFile', () => {
  class FakeXhr {
    static last: FakeXhr;
    upload: { onprogress?: (e: Partial<ProgressEvent>) => void } = {};
    headers: Record<string, string> = {};
    status = 0;
    sent: unknown;
    onload?: () => void;
    onerror?: () => void;
    open = vi.fn();
    constructor() {
      FakeXhr.last = this;
    }
    setRequestHeader(name: string, value: string) {
      this.headers[name] = value;
    }
    send(body: unknown) {
      this.sent = body;
    }
  }
  beforeEach(() => vi.stubGlobal('XMLHttpRequest', FakeXhr));
  afterEach(() => vi.unstubAllGlobals());

  it('manda o arquivo por PUT, fora do service worker, contando o progresso', async () => {
    const file = mp3('a.mp3');
    const progress: number[] = [];
    const done = uploadFile('https://envio.test/a?token=t', file, (p) => progress.push(p));
    const xhr = FakeXhr.last;
    expect(xhr.open).toHaveBeenCalledWith('PUT', 'https://envio.test/a?token=t&ngsw-bypass=true');
    expect(xhr.headers).toEqual({}); // o navegador põe o tipo do formulário
    const form = xhr.sent as FormData;
    // O nome do arquivo é aleatório e ele nunca muda: a TV guarda e não baixa de novo a cada repetição.
    expect(form.get('cacheControl')).toBe('31536000');
    const sent = form.get('') as File;
    expect([sent.type, await sent.text()]).toEqual(['audio/mpeg', 'x']);
    xhr.upload.onprogress!({ lengthComputable: true, loaded: 1, total: 3 });
    xhr.status = 200;
    xhr.onload!();
    await done;
    expect(progress).toEqual([33]);
  });

  it('recusa do armazenamento e queda da rede viram erro', async () => {
    const refused = uploadFile('https://envio.test/a?t=1', mp3('a.mp3'), () => undefined);
    FakeXhr.last.status = 401;
    FakeXhr.last.onload!();
    await expect(refused).rejects.toThrow('401');
    const offline = uploadFile('https://envio.test/a?t=1', mp3('a.mp3'), () => undefined);
    FakeXhr.last.onerror!();
    await expect(offline).rejects.toThrow();
  });
});
