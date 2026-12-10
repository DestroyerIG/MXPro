import { HttpTestingController } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import type { EventCategoryDto, StaffRegistrationDto } from '@mxpro/shared';
import { provideTestHttp, signInAs } from '../../../../core/auth/session.testing';
import { eventCategoriesUrl } from '../../events/events-api';
import { settle } from '../../events/events.testing';
import { eventRegistrationsUrl } from '../staff-registrations-api';
import { ManualRegistrationDialog } from './manual-registration-dialog';

const EVENT_ID = '019a8f00-0000-7000-8000-000000000102';
const CATEGORY_ID = '019a8f00-0000-7000-8000-0000000000c1';
const PILOT_ID = '019a8f00-0000-7000-8000-0000000000a1';
const CATEGORIES: EventCategoryDto[] = [
  { id: CATEGORY_ID, eventId: EVENT_ID, category: { id: 'c1', name: 'Enduro Pro' }, modality: 'ENDURO', entryFeeCents: 0, maxEntries: null, heatCount: 0 },
];
const CREATED = { id: 'r1', raceNumber: '27' } as StaffRegistrationDto;
/** Espera de verdade: o debounce da busca usa o relógio real (300 ms). */
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const SEARCH_URL = (q: string) => `/api/pilots?search=${q}`;

describe('ManualRegistrationDialog (nova inscrição)', () => {
  let http: HttpTestingController;
  let el: HTMLElement;
  let created: StaffRegistrationDto[];

  beforeAll(() => {
    HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) {
      this.open = true;
    };
    HTMLDialogElement.prototype.close ??= function (this: HTMLDialogElement) {
      this.open = false;
      this.dispatchEvent(new Event('close'));
    };
  });

  async function setup() {
    TestBed.configureTestingModule({ providers: [provideTestHttp()] });
    http = TestBed.inject(HttpTestingController);
    await signInAs('SECRETARY');
    const fixture = TestBed.createComponent(ManualRegistrationDialog);
    fixture.componentRef.setInput('eventId', EVENT_ID);
    created = [];
    fixture.componentInstance.created.subscribe((r) => created.push(r));
    fixture.detectChanges();
    el = fixture.nativeElement as HTMLElement;
    fixture.componentInstance.open();
    fixture.detectChanges();
    await settle();
    TestBed.tick();
    http.expectOne(eventCategoriesUrl(EVENT_ID)).flush({ categories: CATEGORIES });
    await settle();
    await fixture.whenStable();
    return fixture;
  }

  const field = (label: string) =>
    [...el.querySelectorAll('ui-form-field')].find((f) => f.querySelector('label')?.textContent?.trim().startsWith(label))!.querySelector(
      'input, select',
    ) as HTMLInputElement;
  const type = (target: HTMLInputElement, value: string) => {
    target.value = value;
    target.dispatchEvent(new Event('input'));
    target.dispatchEvent(new Event('change'));
  };
  const button = (text: string) => [...el.querySelectorAll('button')].find((b) => b.textContent?.replace(/\s+/g, ' ').trim() === text)!;
  const consent = () => el.querySelector<HTMLInputElement>('input[type=checkbox]')!;

  async function typeSearch(fixture: Awaited<ReturnType<typeof setup>>, text: string) {
    type(field('Buscar piloto'), text);
    fixture.detectChanges();
    await wait(350);
    TestBed.tick();
    await settle();
  }

  async function fillRegistration(fixture: Awaited<ReturnType<typeof setup>>) {
    type(field('Categoria'), CATEGORY_ID);
    type(field('Nº de largada'), '27');
    type(field('Moto'), 'Honda CRF 250F');
    fixture.detectChanges();
  }

  it('busca com debounce de 300 ms e só a partir de 2 caracteres', async () => {
    const fixture = await setup();
    await typeSearch(fixture, 'r');
    http.expectNone((r) => r.url.startsWith('/api/pilots'));
    type(field('Buscar piloto'), 'ra');
    type(field('Buscar piloto'), 'raf');
    fixture.detectChanges();
    await wait(150);
    TestBed.tick();
    http.expectNone((r) => r.url.startsWith('/api/pilots')); // ainda dentro dos 300 ms
    await wait(250);
    TestBed.tick();
    await settle();
    http.expectOne(SEARCH_URL('raf')).flush({ pilots: [{ id: PILOT_ID, name: 'Rafael Menezes', emailMasked: 'r***@gmail.com', lastRaceNumber: '27' }] });
    await settle();
    await fixture.whenStable();
    expect(el.textContent).toContain('Rafael Menezes');
    expect(el.textContent).toContain('r***@gmail.com');
  });

  it('piloto da busca + termo em papel: envia existingPilotId, fecha e avisa o pai', async () => {
    const fixture = await setup();
    await typeSearch(fixture, 'raf');
    http.expectOne(SEARCH_URL('raf')).flush({ pilots: [{ id: PILOT_ID, name: 'Rafael Menezes', emailMasked: 'r***@gmail.com', lastRaceNumber: '27' }] });
    await settle();
    await fixture.whenStable();
    [...el.querySelectorAll('ul button')][0]!.dispatchEvent(new Event('click'));
    fixture.detectChanges();
    await fillRegistration(fixture);

    // sem o termo: não envia
    button('Confirmar inscrição').click();
    await settle();
    await fixture.whenStable();
    http.expectNone(eventRegistrationsUrl(EVENT_ID) + '/manual');
    expect(el.textContent).toContain('assinados em papel');

    consent().click();
    fixture.detectChanges();
    button('Confirmar inscrição').click();
    await settle();
    const req = http.expectOne(eventRegistrationsUrl(EVENT_ID) + '/manual');
    expect(req.request.body).toEqual({
      pilot: { existingPilotId: PILOT_ID },
      eventCategoryId: CATEGORY_ID,
      raceNumber: '27',
      bike: 'Honda CRF 250F',
      paperConsent: true,
    });
    req.flush(CREATED, { status: 201, statusText: 'Created' });
    await settle();
    expect(created).toEqual([CREATED]);
    expect(el.querySelector('dialog')!.open).toBe(false);
  });

  it('piloto novo com e-mail que já existe: mostra o aviso e "Usar este piloto" troca para o existente', async () => {
    const fixture = await setup();
    button('Cadastrar piloto novo').click();
    fixture.detectChanges();
    type(field('Nome completo'), 'Rafael Menezes');
    type(field('E-mail'), 'rafael@gmail.com');
    await fillRegistration(fixture);
    consent().click();
    fixture.detectChanges();
    button('Confirmar inscrição').click();
    await settle();
    const req = http.expectOne(eventRegistrationsUrl(EVENT_ID) + '/manual');
    expect(req.request.body.pilot).toEqual({ name: 'Rafael Menezes', email: 'rafael@gmail.com' });
    req.flush(
      { code: 'PILOT_EMAIL_EXISTS', message: 'Já existe um piloto com este e-mail. Use o piloto já cadastrado.', details: { pilotId: PILOT_ID } },
      { status: 409, statusText: 'Conflict' },
    );
    await settle();
    await fixture.whenStable();
    expect(el.textContent).toContain('Já existe um piloto com este e-mail.');

    button('Usar este piloto').click();
    fixture.detectChanges();
    button('Confirmar inscrição').click();
    await settle();
    const again = http.expectOne(eventRegistrationsUrl(EVENT_ID) + '/manual');
    expect(again.request.body.pilot).toEqual({ existingPilotId: PILOT_ID });
    again.flush(CREATED, { status: 201, statusText: 'Created' });
    await settle();
    expect(created).toHaveLength(1);
  });

  it('WhatsApp opcional: inválido avisa no campo e não envia; válido vai junto', async () => {
    const fixture = await setup();
    button('Cadastrar piloto novo').click();
    fixture.detectChanges();
    type(field('Nome completo'), 'Rafael Menezes');
    await fillRegistration(fixture);
    type(field('WhatsApp'), '9999');
    consent().click();
    fixture.detectChanges();
    button('Confirmar inscrição').click();
    await settle();
    await fixture.whenStable();
    http.expectNone(eventRegistrationsUrl(EVENT_ID) + '/manual');
    expect(el.textContent).toContain('Informe o WhatsApp com DDD, ex.: (83) 99999-0000.');

    type(field('WhatsApp'), '(83) 99999-0000');
    fixture.detectChanges();
    button('Confirmar inscrição').click();
    await settle();
    const req = http.expectOne(eventRegistrationsUrl(EVENT_ID) + '/manual');
    expect(req.request.body.whatsapp).toBe('(83) 99999-0000');
    req.flush(CREATED, { status: 201, statusText: 'Created' });
    await settle();
  });

  it('sem escolher piloto nem cadastrar um novo: avisa e não envia', async () => {
    const fixture = await setup();
    await fillRegistration(fixture);
    consent().click();
    fixture.detectChanges();
    button('Confirmar inscrição').click();
    await settle();
    await fixture.whenStable();
    http.expectNone(eventRegistrationsUrl(EVENT_ID) + '/manual');
    expect(el.textContent).toContain('Escolha um piloto da busca');
  });
});
