import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { type ComponentFixture, TestBed } from '@angular/core/testing';
import { type Branding, DEFAULT_BRANDING } from '@mxpro/shared';
import { BRANDING_URL, BrandingService } from '../../../core/branding/branding.service';
import { BrandSettings } from './brand-settings';
import { LOGO_PATHS, toFormModel, toRequest } from './brand-form';

const CURRENT: Branding = {
  brandName: 'Copa Verão',
  brandNameAccent: 'Copa',
  primaryColor: '#1C7ED6',
  logoUrl: null,
  publicNameDisplay: 'INITIALS',
};

describe('BrandSettings (/painel/configuracoes)', () => {
  let http: HttpTestingController;
  let fixture: ComponentFixture<BrandSettings>;
  let root: HTMLElement;

  beforeEach(() => {
    localStorage.clear();
    TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting()] });
    http = TestBed.inject(HttpTestingController);
  });

  async function open(current: Branding = CURRENT) {
    fixture = TestBed.createComponent(BrandSettings);
    root = fixture.nativeElement as HTMLElement;
    const get = http.expectOne(BRANDING_URL);
    expect(get.request.cache).toBe('no-cache');
    get.flush(current);
    await settle();
  }
  /** Deixa as promessas da tela (HttpClient -> firstValueFrom) terminarem e a tela redesenhar. */
  async function settle() {
    await new Promise((resolve) => setTimeout(resolve));
    await fixture.whenStable();
  }
  const byLabel = (text: string) => {
    const label = Array.from(root.querySelectorAll('label')).find((l) => l.textContent?.includes(text))!;
    return root.querySelector<HTMLInputElement>(`#${label.getAttribute('for')}`)!;
  };
  const radio = (group: 'logo' | 'public-name', value: string) =>
    root.querySelectorAll('fieldset')[group === 'logo' ? 0 : 1].querySelector<HTMLInputElement>(`input[value="${value}"]`)!;
  async function type(el: HTMLInputElement, value: string) {
    el.value = value;
    el.dispatchEvent(new Event('input'));
    await fixture.whenStable();
  }
  async function save() {
    root.querySelector<HTMLButtonElement>('button[type="submit"]')!.click();
    await fixture.whenStable();
  }
  const errors = () => Array.from(root.querySelectorAll('ui-form-field p.text-danger-text')).map((p) => p.textContent?.trim());

  it('carrega os valores atuais da API nos campos', async () => {
    await open();
    expect(byLabel('Nome da marca').value).toBe('Copa Verão');
    expect(byLabel('Destaque do nome').value).toBe('Copa');
    expect(byLabel('Cor principal').value).toBe('#1C7ED6');
    expect(radio('logo', 'NONE').checked).toBe(true);
    expect(radio('public-name', 'INITIALS').checked).toBe(true);
  });

  it('mostra as mensagens do schema embaixo dos campos e não chama a API', async () => {
    await open();
    await type(byLabel('Nome da marca'), '');
    await type(byLabel('Cor principal'), 'laranja');
    await type(byLabel('Destaque do nome'), 'XYZ');
    await save();
    expect(errors()).toContain('Informe o nome.');
    expect(errors()).toContain('Use uma cor no formato #RRGGBB, ex.: #E8590C.');
    http.expectNone(BRANDING_URL);
    expect(byLabel('Cor principal').getAttribute('aria-describedby')).toBeTruthy();
    expect(byLabel('Cor principal').getAttribute('aria-invalid')).toBe('true');
  });

  it('destaque que não é o começo do nome e logo fora de https dão erro', async () => {
    await open();
    await type(byLabel('Destaque do nome'), 'Verão');
    radio('logo', 'OTHER').click();
    await fixture.whenStable();
    await type(byLabel('Endereço do logo'), 'http://exemplo.com/logo.png');
    await save();
    expect(errors()).toEqual([
      'O destaque precisa ser o começo do nome (ex.: "RD" em "RD Cronometragem").',
      'Use um endereço que comece com https://.',
    ]);
  });

  it('prévia mantém a última cor válida enquanto o texto estiver inválido', async () => {
    await open();
    const button = () => root.querySelector<HTMLElement>('[data-testid="preview-button"]')!;
    await type(byLabel('Cor principal'), '#2F9E44');
    const valid = button().style.backgroundColor;
    await type(byLabel('Cor principal'), '#2F9');
    expect(button().style.backgroundColor).toBe(valid);
  });

  describe('mapeamento do logo', () => {
    it('API -> rádios: caminho do próprio site marca branco/colorido; outro endereço marca "Outro"', () => {
      const base = { ...DEFAULT_BRANDING };
      expect(toFormModel({ ...base, logoUrl: null }).logoChoice).toBe('NONE');
      expect(toFormModel({ ...base, logoUrl: `https://outro.site${LOGO_PATHS.WHITE}` }).logoChoice).toBe('WHITE');
      expect(toFormModel({ ...base, logoUrl: `https://x.com${LOGO_PATHS.COLOR}` }).logoChoice).toBe('COLOR');
      expect(toFormModel({ ...base, logoUrl: 'https://cdn.com/a.png' })).toMatchObject({
        logoChoice: 'OTHER',
        logoCustomUrl: 'https://cdn.com/a.png',
      });
    });

    it('rádios -> API: logos do site vão como URL absoluta; "Nenhum" vai null', () => {
      const model = toFormModel(DEFAULT_BRANDING);
      expect(toRequest({ ...model, logoChoice: 'NONE' }, 'https://app.test').logoUrl).toBeNull();
      expect(toRequest({ ...model, logoChoice: 'WHITE' }, 'https://app.test').logoUrl).toBe('https://app.test/brand/logo-horizontal-branca.png');
      expect(toRequest({ ...model, logoChoice: 'COLOR' }, 'https://app.test').logoUrl).toBe('https://app.test/brand/logo-horizontal-colorida.png');
      expect(toRequest({ ...model, logoChoice: 'OTHER', logoCustomUrl: 'https://cdn.com/a.png' }, 'https://app.test').logoUrl).toBe('https://cdn.com/a.png');
    });

    it('na tela: logo do site marca o rádio certo e "Outro endereço" mostra o campo do endereço', async () => {
      await open({ ...CURRENT, logoUrl: 'https://app.exemplo.com' + LOGO_PATHS.COLOR });
      expect(radio('logo', 'COLOR').checked).toBe(true);
      expect(root.textContent).not.toContain('Endereço do logo');
      radio('logo', 'OTHER').click();
      await fixture.whenStable();
      expect(byLabel('Endereço do logo')).toBeTruthy();
    });
  });

  it('salvar envia o objeto completo por PUT, aplica a marca e mostra "Marca salva."', async () => {
    await open();
    const branding = TestBed.inject(BrandingService);
    await type(byLabel('Nome da marca'), 'Copa Inverno');
    await type(byLabel('Cor principal'), '#2f9e44');
    await save();
    const req = http.expectOne(BRANDING_URL);
    expect(req.request.method).toBe('PUT');
    expect(req.request.body).toEqual({
      brandName: 'Copa Inverno',
      brandNameAccent: 'Copa',
      primaryColor: '#2f9e44',
      logoUrl: null,
      publicNameDisplay: 'INITIALS',
    });
    expect(root.querySelector<HTMLButtonElement>('button[type="submit"]')!.disabled).toBe(true); // durante o envio
    req.flush({ ...CURRENT, brandName: 'Copa Inverno', primaryColor: '#2F9E44' });
    await settle();
    expect(branding.branding().brandName).toBe('Copa Inverno');
    expect(document.documentElement.style.getPropertyValue('--brand-primary')).toBe('#2f9e44');
    expect(JSON.parse(localStorage.getItem('mxpro.branding')!).primaryColor).toBe('#2F9E44');
    expect(root.textContent).toContain('Marca salva.');
    expect(root.querySelector<HTMLButtonElement>('button[type="submit"]')!.disabled).toBe(false);
  });

  it('erro 400 da API com campo aparece embaixo do campo', async () => {
    await open();
    await save();
    http.expectOne(BRANDING_URL).flush(
      { code: 'VALIDATION_ERROR', message: 'Dados inválidos.', details: [{ field: 'brandName', message: 'Nome já em uso.' }] },
      { status: 400, statusText: 'Bad Request' },
    );
    await settle();
    expect(errors()).toEqual(['Nome já em uso.']);
    expect(root.textContent).not.toContain('Marca salva.');
  });

  it('logo do site com origem http: salvar mostra erro geral e não chama a API', async () => {
    await open(); // o teste roda em http://localhost, então a URL absoluta do logo reprova no schema
    radio('logo', 'COLOR').click();
    await fixture.whenStable();
    await save();
    http.expectNone(BRANDING_URL);
    expect(root.querySelector('[role="alert"]')?.textContent).toContain('https://');
  });

  it('erro 400 de campo sem lugar na tela cai na mensagem geral', async () => {
    await open();
    await save();
    http.expectOne(BRANDING_URL).flush(
      { code: 'VALIDATION_ERROR', message: 'Exibição inválida.', details: [{ field: 'publicNameDisplay', message: 'x' }] },
      { status: 400, statusText: 'Bad Request' },
    );
    await settle();
    expect(root.querySelector('[role="alert"]')?.textContent).toContain('Exibição inválida.');
  });

  it('erro 400 sem campo aparece como mensagem geral', async () => {
    await open();
    await save();
    http.expectOne(BRANDING_URL).flush({ code: 'BAD_REQUEST', message: 'Algo não está certo.' }, { status: 400, statusText: 'Bad Request' });
    await settle();
    expect(root.querySelector('[role="alert"]')?.textContent).toContain('Algo não está certo.');
  });
});
