import { HttpTestingController } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import type { EventSponsorDto } from '@mxpro/shared';
import { provideTestHttp } from '../../../../core/auth/session.testing';
import { SHRINK_IMAGE } from '../event-form/event-logo/event-logo';
import { eventBoardUrl, eventSponsorsUrl, sponsorImageSrc, sponsorImagesUrl } from '../events-api';
import { DRAFT_STAGE_3, settle } from '../events.testing';
import { EventSponsors } from './event-sponsors';

const EVENT_ID = DRAFT_STAGE_3.id;
const URL = eventSponsorsUrl(EVENT_ID);
const BOARD_URL = eventBoardUrl(EVENT_ID);
const IMAGES_URL = sponsorImagesUrl(EVENT_ID);
/** Patrocinador com a imagem enviada. */
const sponsor = (n: number): EventSponsorDto => ({ id: `s${n}`, name: `Patrocinador ${n}`, logoUrl: null, imageId: `img-${n}`, imageVersion: `v${n}`, position: n - 1 });
/** Cadastro antigo, por link. */
const legacy = (n: number): EventSponsorDto => ({ ...sponsor(n), logoUrl: `https://cdn.exemplo.com/${n}.png`, imageId: null, imageVersion: null });
/** Redutor falso: o jsdom não desenha em canvas. */
const shrink = vi.fn(async (_file: Blob) => ({ contentType: 'image/png' as const, dataBase64: 'iVBORw0KGgo=' }));

describe('EventSponsors (aba Patrocinadores do evento)', () => {
  let http: HttpTestingController;

  async function setup(sponsors: EventSponsorDto[] = [sponsor(1), sponsor(2)], editable = true, alternatesEnduro = false) {
    shrink.mockClear();
    TestBed.configureTestingModule({ providers: [provideTestHttp(), { provide: SHRINK_IMAGE, useValue: shrink }] });
    http = TestBed.inject(HttpTestingController);
    const fixture = TestBed.createComponent(EventSponsors);
    fixture.componentRef.setInput('eventId', EVENT_ID);
    fixture.componentRef.setInput('editable', editable);
    fixture.detectChanges();
    await settle();
    http.expectOne(URL).flush({ sponsors });
    http.expectOne(BOARD_URL).flush({ alternatesEnduro });
    await settle();
    await fixture.whenStable();
    const root = fixture.nativeElement as HTMLElement;
    const click = async (text: string) => {
      Array.from(root.querySelectorAll<HTMLButtonElement>('button')).find((b) => b.textContent?.trim() === text)!.click();
      await settle();
      await fixture.whenStable();
    };
    const inputs = (label: string) => Array.from(root.querySelectorAll<HTMLInputElement>(`input[aria-label^="${label}"]`));
    const type = async (input: HTMLInputElement, value: string) => {
      input.value = value;
      input.dispatchEvent(new Event('input'));
      await fixture.whenStable();
    };
    const names = () => inputs('Nome').map((i) => i.value);
    /** Escolhe um arquivo no campo de imagem da linha `index`. */
    const pick = async (index: number) => {
      const input = inputs('Imagem do patrocinador')[index]!;
      Object.defineProperty(input, 'files', { value: [new File(['x'], 'logo.png', { type: 'image/png' })], configurable: true });
      input.dispatchEvent(new Event('change'));
      await settle();
    };
    return { fixture, root, click, inputs, type, names, pick };
  }

  afterEach(() => http.verify());

  it('carrega a lista com a prévia: imagem enviada pela rota do painel, cadastro antigo pelo link', async () => {
    const { root, names } = await setup([sponsor(1), legacy(2)]);
    expect(names()).toEqual(['Patrocinador 1', 'Patrocinador 2']);
    expect(Array.from(root.querySelectorAll('img')).map((i) => i.getAttribute('src'))).toEqual([
      sponsorImageSrc(EVENT_ID, 'img-1', 'v1'),
      'https://cdn.exemplo.com/2.png',
    ]);
    expect(root.textContent).toContain('Logo por link (cadastro antigo)');
    expect(root.querySelector('input[type="url"]')).toBeNull();
  });

  it('adicionar, enviar a imagem, reordenar e salvar envia o PUT na ordem certa', async () => {
    const { fixture, root, click, inputs, type, names, pick } = await setup([sponsor(1), legacy(2)]);
    await click('Adicionar patrocinador');
    await type(inputs('Nome').at(-1)!, 'Novo');
    await pick(2);
    expect(shrink).toHaveBeenCalledTimes(1);
    const upload = http.expectOne(IMAGES_URL);
    expect(upload.request.method).toBe('POST');
    expect(upload.request.body).toEqual({ contentType: 'image/png', dataBase64: 'iVBORw0KGgo=' });
    upload.flush({ imageId: 'img-novo', imageVersion: 'vn' });
    await settle();
    await fixture.whenStable();
    expect(root.querySelectorAll('img')[2]!.getAttribute('src')).toBe(sponsorImageSrc(EVENT_ID, 'img-novo', 'vn'));

    // Sobe o terceiro para o topo (dois cliques).
    const up = () => Array.from(root.querySelectorAll<HTMLButtonElement>('button[aria-label^="Subir"]'));
    up()[2].click();
    await settle();
    up()[1].click();
    await settle();
    expect(names()).toEqual(['Novo', 'Patrocinador 1', 'Patrocinador 2']);

    await click('Salvar patrocinadores');
    const req = http.expectOne(URL);
    expect(req.request.method).toBe('PUT');
    // O cadastro antigo segue com o link; os outros, com a imagem.
    expect(req.request.body).toEqual({
      sponsors: [
        { name: 'Novo', imageId: 'img-novo' },
        { name: 'Patrocinador 1', imageId: 'img-1' },
        { name: 'Patrocinador 2', logoUrl: 'https://cdn.exemplo.com/2.png' },
      ],
    });
    req.flush({ sponsors: [] });
  });

  it('trocar a imagem de um cadastro antigo deixa de usar o link', async () => {
    const { fixture, click, pick } = await setup([legacy(1)]);
    await pick(0);
    http.expectOne(IMAGES_URL).flush({ imageId: 'img-x', imageVersion: 'vx' });
    await settle();
    await fixture.whenStable();
    await click('Salvar patrocinadores');
    const req = http.expectOne(URL);
    expect(req.request.body).toEqual({ sponsors: [{ name: 'Patrocinador 1', imageId: 'img-x' }] });
    req.flush({ sponsors: [] });
  });

  it('remove um patrocinador da lista', async () => {
    const { root, names } = await setup();
    root.querySelector<HTMLButtonElement>('button[aria-label^="Remover"]')!.click();
    await settle();
    expect(names()).toEqual(['Patrocinador 2']);
  });

  it('patrocinador sem imagem: avisa e não envia', async () => {
    const { root, click, inputs, type } = await setup([]);
    await click('Adicionar patrocinador');
    await type(inputs('Nome')[0]!, 'Sem logo');
    await click('Salvar patrocinadores');
    http.expectNone(URL);
    expect(root.querySelector('[role="alert"]')?.textContent).toContain('envie a imagem do logo');
  });

  it('imagem recusada pela API: aviso e a linha continua sem imagem', async () => {
    const { fixture, root, click, inputs, type, pick } = await setup([]);
    await click('Adicionar patrocinador');
    await type(inputs('Nome')[0]!, 'X');
    await pick(0);
    http.expectOne(IMAGES_URL).flush({ code: 'INVALID_LOGO', message: 'Envie uma imagem PNG, JPG ou WebP de até 1 MB.' }, { status: 400, statusText: 'Bad Request' });
    await settle();
    await fixture.whenStable();
    expect(root.querySelector('img')).toBeNull();
    expect(root.textContent).toContain('sem imagem');
  });

  it('erro 400 da API aparece na tela', async () => {
    const { fixture, root, click } = await setup();
    await click('Salvar patrocinadores');
    http.expectOne(URL).flush({ code: 'VALIDATION_ERROR', message: 'Use no máximo 20 patrocinadores.' }, { status: 400, statusText: 'Bad Request' });
    await settle();
    await fixture.whenStable();
    expect(root.querySelector('[role="alert"]')?.textContent).toContain('Use no máximo 20 patrocinadores.');
  });

  it('mostra os links da página ao vivo e do telão', async () => {
    const { root } = await setup();
    const links = Array.from(root.querySelectorAll('a')).map((a) => [a.textContent?.trim(), a.getAttribute('href')]);
    expect(links).toEqual([
      ['Abrir página ao vivo', `/ao-vivo/${EVENT_ID}`],
      ['Abrir telão', `/ao-vivo/${EVENT_ID}/telao`],
    ]);
  });

  it('somente leitura: sem botões de edição nem envio de imagem', async () => {
    const { root, names } = await setup([sponsor(1)], false);
    expect(root.querySelector('button')).toBeNull();
    expect(root.querySelector('input[type="file"]')).toBeNull();
    expect(names()).toEqual(['Patrocinador 1']);
  });

  describe('opção do telão: alternar com o Enduro', () => {
    const box = (root: HTMLElement) => root.querySelector<HTMLInputElement>('[data-testid="board-alternates-enduro"]')!;

    it('mostra o valor gravado e, ao marcar, grava na hora', async () => {
      const { fixture, root } = await setup();
      expect(box(root).checked).toBe(false);
      box(root).click();
      await settle();
      const req = http.expectOne(BOARD_URL);
      expect(req.request.method).toBe('PUT');
      expect(req.request.body).toEqual({ alternatesEnduro: true });
      req.flush({ alternatesEnduro: true });
      await settle();
      await fixture.whenStable();
      expect(box(root).checked).toBe(true);
    });

    it('erro ao gravar: mostra a mensagem e volta ao valor gravado', async () => {
      const { fixture, root } = await setup([], true, true);
      box(root).click();
      await settle();
      http.expectOne(BOARD_URL).flush({ code: 'X', message: 'Falhou.' }, { status: 409, statusText: 'Conflito' });
      await settle();
      await fixture.whenStable();
      expect(root.querySelector('[role="alert"]')?.textContent).toContain('Falhou.');
      expect(box(root).checked).toBe(true);
    });

    it('sem permissão de editar: caixa desabilitada', async () => {
      const { root } = await setup([], false);
      expect(box(root).disabled).toBe(true);
    });
  });
});
