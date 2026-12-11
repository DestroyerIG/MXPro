import { HttpTestingController } from '@angular/common/http/testing';
import { type ComponentFixture, TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import type { EventCategoryDto, ScreenDto } from '@mxpro/shared';
import { provideTestHttp, signInAs } from '../../../core/auth/session.testing';
import { ToastService } from '../../../shared/ui/toast/toast.service';
import { EVENTS_URL, eventCategoriesUrl } from '../events/events-api';
import { DRAFT_STAGE_3, eventDto, settle } from '../events/events.testing';
import { SCREENS_URL } from './screens-api';
import { ScreensPage } from './screens-page';

const EVENT = eventDto();
const OTHER = eventDto({ id: '019a8f00-0000-7000-8000-000000000201', name: 'Copa Inverno', startDate: '2027-07-10', endDate: '2027-07-10' });

const screen = (patch: Partial<ScreenDto>): ScreenDto => ({
  id: 's-1',
  name: 'TV da largada',
  eventId: EVENT.id,
  eventName: EVENT.name,
  categoryId: null,
  categoryName: null,
  online: true,
  lastSeenAt: '2027-03-13T12:00:00.000Z',
  ...patch,
});
const LARGADA = screen({});
const BOX = screen({ id: 's-2', name: 'TV do box', categoryId: 'cat-mx2', categoryName: 'MX2', online: false });

const category = (id: string, name: string): EventCategoryDto => ({
  id: `ec-${id}`,
  eventId: EVENT.id,
  category: { id, name },
  modality: 'MOTOCROSS',
  entryFeeCents: 15000,
  maxEntries: null,
  heatCount: 1,
});

describe('ScreensPage (/painel/teloes)', () => {
  let http: HttpTestingController;
  let fixture: ComponentFixture<ScreensPage>;
  let el: HTMLElement;

  beforeAll(() => {
    // O jsdom não implementa <dialog>: só preenche o que falta, para o estado "aberto" existir nos testes.
    HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) {
      this.open = true;
    };
    HTMLDialogElement.prototype.close ??= function (this: HTMLDialogElement) {
      this.open = false;
      this.dispatchEvent(new Event('close'));
    };
  });

  async function load(screens: ScreenDto[] = [LARGADA, BOX]) {
    TestBed.configureTestingModule({ providers: [provideRouter([]), provideTestHttp()] });
    http = TestBed.inject(HttpTestingController);
    await signInAs('SECRETARY');
    fixture = TestBed.createComponent(ScreensPage);
    el = fixture.nativeElement as HTMLElement;
    fixture.detectChanges();
    await flushList(screens);
  }
  async function flushList(screens: ScreenDto[]) {
    await settle();
    TestBed.tick();
    http.expectOne((r) => r.url === SCREENS_URL).flush({ screens });
    await settle();
    await fixture.whenStable();
  }
  afterEach(() => fixture?.destroy());

  const rows = () => Array.from(el.querySelectorAll('tbody tr'));
  const rowOf = (name: string) => rows().find((r) => r.textContent?.includes(name))!;
  const text = (node: Element) => node.textContent?.replace(/\s+/g, ' ').trim() ?? '';
  const button = (scope: ParentNode, label: string) =>
    Array.from(scope.querySelectorAll('button')).find((b) => text(b) === label)!;
  const toasts = () => TestBed.inject(ToastService).toasts().map((t) => t.message);
  const dialog = () => el.querySelector('app-screen-dialog dialog') as HTMLDialogElement;
  const field = (label: string) =>
    Array.from(dialog().querySelectorAll('ui-form-field')).find((f) => f.querySelector('label')?.textContent?.includes(label))!;
  const type = (label: string, value: string) => {
    const input = field(label).querySelector('input')!;
    input.value = value;
    input.dispatchEvent(new Event('input'));
  };
  const choose = (label: string, value: string) => {
    const select = field(label).querySelector('select')!;
    select.value = value;
    select.dispatchEvent(new Event('change'));
  };
  /** Abre o diálogo e responde os eventos e as categorias do evento escolhido. */
  async function openDialog(label: string, scope: ParentNode = el) {
    button(scope, label).click();
    await settle();
    TestBed.tick();
    http.match(EVENTS_URL).forEach((r) => r.flush({ events: [EVENT, OTHER, DRAFT_STAGE_3] }));
    await settle();
    TestBed.tick();
    http.match(eventCategoriesUrl(EVENT.id)).forEach((r) => r.flush({ categories: [category('cat-mx1', 'MX1'), category('cat-mx2', 'MX2')] }));
    await settle();
    await fixture.whenStable();
  }

  it('lista as TVs com o que cada uma mostra e se está conectada; mostra o endereço para a TV', async () => {
    await load();
    expect(text(rowOf('TV da largada'))).toContain(`${EVENT.name} • Todas as categorias`);
    expect(rowOf('TV da largada').querySelector('ui-status-badge')?.textContent?.trim()).toBe('Conectada');
    expect(text(rowOf('TV do box'))).toContain(`${EVENT.name} • Só MX2`);
    expect(rowOf('TV do box').querySelector('ui-status-badge')?.textContent?.trim()).toBe('Sem sinal');
    expect(el.querySelector('[data-testid="tv-address"]')?.textContent).toBe(`${location.origin}/telao`);
  });

  it('sem TV: diz que nenhuma está conectada', async () => {
    await load([]);
    expect(el.textContent).toContain('Nenhuma TV conectada ainda.');
  });

  it('Conectar TV: código, nome e o próximo evento publicado já escolhido; só eventos publicados na lista', async () => {
    await load();
    await openDialog('Conectar TV');
    expect(dialog().open).toBe(true);
    const events = Array.from(field('Evento').querySelectorAll('option')).map((o) => o.textContent?.trim());
    expect(events.some((e) => e?.includes('Etapa 3'))).toBe(false); // rascunho não aparece
    expect(field('Evento').querySelector('select')!.value).toBe(EVENT.id);
    expect(Array.from(field('O que mostrar').querySelectorAll('option')).map((o) => o.textContent?.trim())).toEqual([
      'Todas as categorias (rodízio)',
      'Só MX1',
      'Só MX2',
    ]);

    type('Código', '4827');
    type('Nome da TV', 'TV do pódio');
    choose('O que mostrar', 'cat-mx2');
    await fixture.whenStable();
    button(dialog(), 'Conectar').click();
    await settle();
    const post = http.expectOne((r) => r.method === 'POST' && r.url === `${SCREENS_URL}/pair`);
    expect(post.request.body).toEqual({ code: '4827', name: 'TV do pódio', eventId: EVENT.id, categoryId: 'cat-mx2' });
    post.flush(screen({ id: 's-3', name: 'TV do pódio' }), { status: 201, statusText: 'Created' });
    await settle();
    await flushList([LARGADA, BOX]);
    expect(dialog().open).toBe(false);
    expect(toasts()).toContain('TV do pódio conectada. Ela muda para o telão em instantes.');
  });

  it('código errado: a mensagem da API aparece junto do campo, e o diálogo continua aberto', async () => {
    await load();
    await openDialog('Conectar TV');
    type('Código', '1111');
    type('Nome da TV', 'TV');
    await fixture.whenStable();
    button(dialog(), 'Conectar').click();
    await settle();
    http
      .expectOne(`${SCREENS_URL}/pair`)
      .flush(
        { code: 'VALIDATION_ERROR', message: 'x', details: [{ field: 'code', message: 'Código não encontrado ou vencido. Confira os números na TV.' }] },
        { status: 400, statusText: 'Bad Request' },
      );
    await settle();
    await fixture.whenStable();
    expect(dialog().open).toBe(true);
    expect(text(field('Código'))).toContain('Código não encontrado ou vencido.');
  });

  it('código com menos de 4 números: avisa e não chama a API', async () => {
    await load();
    await openDialog('Conectar TV');
    type('Código', '48');
    type('Nome da TV', 'TV');
    await fixture.whenStable();
    button(dialog(), 'Conectar').click();
    await settle();
    await fixture.whenStable();
    expect(text(field('Código'))).toContain('Digite os 4 números que aparecem na TV.');
    http.expectNone(`${SCREENS_URL}/pair`);
  });

  it('Alterar troca o evento à distância (a categoria volta para todas, porque é de outro evento)', async () => {
    await load();
    await openDialog('Alterar', rowOf('TV do box'));
    expect(field('Nome da TV').querySelector('input')!.value).toBe('TV do box');
    expect(field('O que mostrar').querySelector('select')!.value).toBe('cat-mx2');
    expect(dialog().querySelector('input[inputmode="numeric"]')).toBeNull(); // sem o código

    choose('Evento', OTHER.id);
    await settle();
    TestBed.tick();
    http.expectOne(eventCategoriesUrl(OTHER.id)).flush({ categories: [] });
    await fixture.whenStable();
    button(dialog(), 'Salvar').click();
    await settle();
    const patch = http.expectOne((r) => r.method === 'PATCH' && r.url === `${SCREENS_URL}/s-2`);
    expect(patch.request.body).toEqual({ name: 'TV do box', eventId: OTHER.id, categoryId: null });
    patch.flush(screen({ ...BOX, eventId: OTHER.id, eventName: OTHER.name, categoryId: null, categoryName: null }));
    await settle();
    await flushList([LARGADA, BOX]);
    expect(toasts()).toContain('TV do box atualizada. A TV muda em até 10 segundos.');
  });

  it('Desconectar pede confirmação e apaga a TV', async () => {
    await load();
    button(rowOf('TV da largada'), 'Desconectar').click();
    await fixture.whenStable();
    const confirm = el.querySelector('ui-confirm-dialog dialog') as HTMLDialogElement;
    expect(confirm.open).toBe(true);
    expect(confirm.textContent).toContain('Desconectar TV da largada?');
    confirm.querySelector('form')!.dispatchEvent(new Event('submit'));
    await settle();
    http.expectOne((r) => r.method === 'DELETE' && r.url === `${SCREENS_URL}/s-1`).flush(null, { status: 204, statusText: 'No Content' });
    await settle();
    await flushList([BOX]);
    expect(toasts()).toContain('TV da largada desconectada.');
    expect(rows()).toHaveLength(1);
  });
});
