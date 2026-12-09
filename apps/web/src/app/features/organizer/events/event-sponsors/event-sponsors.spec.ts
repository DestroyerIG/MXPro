import { HttpTestingController } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import type { EventSponsorDto } from '@mxpro/shared';
import { provideTestHttp } from '../../../../core/auth/session.testing';
import { eventBoardUrl, eventSponsorsUrl } from '../events-api';
import { DRAFT_STAGE_3, settle } from '../events.testing';
import { EventSponsors } from './event-sponsors';

const EVENT_ID = DRAFT_STAGE_3.id;
const URL = eventSponsorsUrl(EVENT_ID);
const BOARD_URL = eventBoardUrl(EVENT_ID);
const sponsor = (n: number): EventSponsorDto => ({ id: `s${n}`, name: `Patrocinador ${n}`, logoUrl: `https://cdn.exemplo.com/${n}.png`, position: n - 1 });

describe('EventSponsors (aba Patrocinadores do evento)', () => {
  let http: HttpTestingController;

  async function setup(sponsors: EventSponsorDto[] = [sponsor(1), sponsor(2)], editable = true, alternatesEnduro = false) {
    TestBed.configureTestingModule({ providers: [provideTestHttp()] });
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
    return { fixture, root, click, inputs, type, names };
  }

  afterEach(() => http.verify());

  it('carrega a lista com a prévia do logo', async () => {
    const { root, names } = await setup();
    expect(names()).toEqual(['Patrocinador 1', 'Patrocinador 2']);
    expect(Array.from(root.querySelectorAll('img')).map((i) => i.getAttribute('src'))).toEqual([
      'https://cdn.exemplo.com/1.png',
      'https://cdn.exemplo.com/2.png',
    ]);
  });

  it('adicionar, reordenar e salvar envia o PUT na ordem certa', async () => {
    const { root, click, inputs, type, names } = await setup();
    await click('Adicionar patrocinador');
    const [nameInput] = inputs('Nome').slice(-1);
    const [logoInput] = inputs('Endereço do logo').slice(-1);
    await type(nameInput, 'Novo');
    await type(logoInput, 'https://cdn.exemplo.com/novo.png');
    // Sobe o terceiro para o topo (dois cliques) e desce o primeiro depois.
    const up = () => Array.from(root.querySelectorAll<HTMLButtonElement>('button[aria-label^="Subir"]'));
    up()[2].click();
    await settle();
    up()[1].click();
    await settle();
    expect(names()).toEqual(['Novo', 'Patrocinador 1', 'Patrocinador 2']);

    await click('Salvar patrocinadores');
    const req = http.expectOne(URL);
    expect(req.request.method).toBe('PUT');
    expect(req.request.body).toEqual({
      sponsors: [
        { name: 'Novo', logoUrl: 'https://cdn.exemplo.com/novo.png' },
        { name: 'Patrocinador 1', logoUrl: 'https://cdn.exemplo.com/1.png' },
        { name: 'Patrocinador 2', logoUrl: 'https://cdn.exemplo.com/2.png' },
      ],
    });
    req.flush({ sponsors: [] });
  });

  it('remove um patrocinador da lista', async () => {
    const { root, names } = await setup();
    root.querySelector<HTMLButtonElement>('button[aria-label^="Remover"]')!.click();
    await settle();
    expect(names()).toEqual(['Patrocinador 2']);
  });

  it('URL http:// mostra erro e não envia', async () => {
    const { root, click, inputs, type } = await setup();
    await type(inputs('Endereço do logo')[0], 'http://cdn.exemplo.com/1.png');
    await click('Salvar patrocinadores');
    http.expectNone(URL);
    expect(root.querySelector('[role="alert"]')?.textContent).toContain('https://');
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

  it('somente leitura: sem botões de edição', async () => {
    const { root, names } = await setup([sponsor(1)], false);
    expect(root.querySelector('button')).toBeNull();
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
