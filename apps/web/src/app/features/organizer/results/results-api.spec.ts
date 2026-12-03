import { TestBed } from '@angular/core/testing';
import { HttpTestingController } from '@angular/common/http/testing';
import { provideTestHttp } from '../../../core/auth/session.testing';
import { toApiProblem } from '../../../core/http/api-problem';
import { ResultsApi, fileNameFromDisposition, officialFileUrl } from './results-api';

describe('fileNameFromDisposition', () => {
  it('lê filename="…" e filename sem aspas', () => {
    expect(fileNameFromDisposition('attachment; filename="resultado-copa-mx2-2099-03-13-rev2.pdf"')).toBe('resultado-copa-mx2-2099-03-13-rev2.pdf');
    expect(fileNameFromDisposition('attachment; filename=resultado.xlsx')).toBe('resultado.xlsx');
  });

  it("filename*=UTF-8''… vence o filename simples e é decodificado", () => {
    expect(fileNameFromDisposition(`attachment; filename="resultado.pdf"; filename*=UTF-8''resultado-ver%C3%A3o.pdf`)).toBe('resultado-verão.pdf');
  });

  it('sem header, sem nome ou nome que é só caminho: null', () => {
    expect(fileNameFromDisposition(null)).toBeNull();
    expect(fileNameFromDisposition('attachment')).toBeNull();
    expect(fileNameFromDisposition('attachment; filename=""')).toBeNull();
    expect(fileNameFromDisposition('attachment; filename="../"')).toBeNull();
  });

  it('tira pastas do nome (o navegador só aceita o nome do arquivo)', () => {
    expect(fileNameFromDisposition('attachment; filename="../../etc/resultado.pdf"')).toBe('resultado.pdf');
  });
});

describe('ResultsApi.downloadOfficial', () => {
  const EVENT_ID = 'ev-1';
  const REV_ID = 'rev-2';
  let http: HttpTestingController;
  let api: ResultsApi;
  let clicked: string[];
  const originalCreate = URL.createObjectURL;
  const originalRevoke = URL.revokeObjectURL;

  beforeEach(() => {
    TestBed.configureTestingModule({ providers: [provideTestHttp()] });
    http = TestBed.inject(HttpTestingController);
    api = TestBed.inject(ResultsApi);
    clicked = [];
    // jsdom não implementa URL.createObjectURL nem o download de verdade: guardamos o nome do <a download>.
    URL.createObjectURL = vi.fn(() => 'blob:resultado');
    URL.revokeObjectURL = vi.fn();
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      clicked.push(this.download);
    });
  });

  afterEach(() => {
    URL.createObjectURL = originalCreate;
    URL.revokeObjectURL = originalRevoke;
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it('usa o nome do arquivo que o servidor manda no content-disposition', async () => {
    const done = api.downloadOfficial(EVENT_ID, REV_ID, 'pdf');
    http
      .expectOne(officialFileUrl(EVENT_ID, REV_ID, 'pdf'))
      .flush(new Blob(['%PDF-']), { headers: { 'content-disposition': 'attachment; filename="resultado-copa-mx2-2099-03-13-rev2.pdf"' } });
    await done;
    expect(clicked).toEqual(['resultado-copa-mx2-2099-03-13-rev2.pdf']);
  });

  it('sem content-disposition (ex.: header não exposto pelo CORS): resultado-oficial.<formato>', async () => {
    const done = api.downloadOfficial(EVENT_ID, REV_ID, 'xlsx');
    http.expectOne(officialFileUrl(EVENT_ID, REV_ID, 'xlsx')).flush(new Blob(['planilha']));
    await done;
    expect(clicked).toEqual(['resultado-oficial.xlsx']);
  });

  it('libera a URL temporária só depois do clique, num próximo ciclo', async () => {
    vi.useFakeTimers();
    const done = api.downloadOfficial(EVENT_ID, REV_ID, 'pdf');
    http.expectOne(officialFileUrl(EVENT_ID, REV_ID, 'pdf')).flush(new Blob(['%PDF-']));
    await done;
    expect(URL.revokeObjectURL).not.toHaveBeenCalled();
    await vi.runAllTimersAsync();
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:resultado');
  });

  it('erro da API vem como Blob: a mensagem em pt-BR da API chega à tela', async () => {
    const done = api.downloadOfficial(EVENT_ID, REV_ID, 'pdf');
    const body = new Blob([JSON.stringify({ code: 'OFFICIAL_NOT_FOUND', message: 'Resultado oficial não encontrado.' })], { type: 'application/json' });
    http.expectOne(officialFileUrl(EVENT_ID, REV_ID, 'pdf')).flush(body, { status: 404, statusText: 'Not Found' });
    const err = await done.then(
      () => null,
      (e: unknown) => e,
    );
    expect(toApiProblem(err).message).toBe('Resultado oficial não encontrado.');
    expect(clicked).toEqual([]);
  });
});
