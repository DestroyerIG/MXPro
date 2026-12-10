import { SETTINGS_ID, type PrismaClient } from '@mxpro/db';
import { type PaymentSettingsDto, buildPixBrCode, readPixBrCode } from '@mxpro/shared';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createPixCharge, refreshPaymentIfStale, registrationPixCode, syncPayment } from '../src/payments/pix.service.ts';
import { pixDeps } from '../src/routes/payments.ts';
import { SESSION_COOKIE, actingAs, integrationApp, resetDb, testDb } from './db-helpers.ts';
import { MP_ENV, connectSellerAccount, fakeOAuth, fakeOrders } from './mp-fakes.ts';

/** Cobrança por Pix manual (BR Code gerado pelo MXPro, sem Mercado Pago) e reserva de 48 h. */

let db: PrismaClient;
let app: Awaited<ReturnType<typeof integrationApp>>;
let mp: ReturnType<typeof fakeOrders>;
let now: Date;

beforeAll(() => {
  db = testDb();
});
afterAll(async () => {
  await db.$disconnect();
});
beforeEach(async () => {
  await app?.close();
  await resetDb(db);
  now = new Date('2027-02-01T12:00:00Z');
  mp = fakeOrders();
  app = await integrationApp(db, MP_ENV, { mercadoPagoOAuth: fakeOAuth(), mercadoPagoOrders: mp.api, now: () => now });
  await connectSellerAccount(db);
});

const hours = (n: number) => new Date(now.getTime() + n * 3_600_000);
const MANUAL = {
  paymentMode: 'MANUAL_PIX' as const,
  manualPixKey: 'tesouraria@copaverao.test',
  manualPixName: 'Associação Motociclística',
  manualPixCity: 'São José',
  manualPixWhatsapp: '5583999990000',
};

async function setSettings(data: Partial<Omit<PaymentSettingsDto, 'paymentMode'>> & { paymentMode?: PaymentSettingsDto['paymentMode'] }) {
  await db.settings.upsert({
    where: { id: SETTINGS_ID },
    create: { id: SETTINGS_ID, brandName: 'MXPro', primaryColor: '#E4572E', ...data },
    update: data,
  });
}

/** Evento publicado, inscrições abertas, MX2 (R$ 150, vagas opcionais). */
async function setup({ maxEntries = null as number | null } = {}) {
  const as = await actingAs(app, db, 'ORGANIZER');
  const event = (
    await as('POST', '/api/events', { name: 'Copa Verão - Etapa 2', startDate: '2027-03-13', endDate: '2027-03-13', venue: 'Pista', city: 'Lages', state: 'SC' })
  ).json();
  const cat = (await as('POST', '/api/categories', { name: 'MX2' })).json();
  const mx2 = (await as('POST', `/api/events/${event.id}/categories`, { categoryId: cat.id, modality: 'MOTOCROSS', entryFeeCents: 15000, maxEntries })).json();
  await db.event.update({
    where: { id: event.id },
    data: { status: 'PUBLISHED', registrationOpensAt: new Date('2027-01-15T12:00:00Z'), registrationClosesAt: new Date('2027-03-11T02:59:00Z') },
  });
  return { event, mx2, url: `/api/public/events/${event.id}/registrations` };
}

const form = (eventCategoryId: string, email = 'rafael@mxpro.test', raceNumber = '27') => ({
  eventCategoryId,
  raceNumber,
  bike: 'Honda CRF 250F',
  team: 'Equipe Exemplo',
  whatsapp: '(83) 99999-0000',
  acceptWaiver: true,
  account: { name: 'Rafael Menezes', email, password: 'senha-forte-1', acceptPrivacy: true },
});
const cookieOf = (res: { cookies: { name: string; value: string }[] }) => res.cookies.find((c) => c.name === SESSION_COOKIE)!.value;
const asPilot = (cookie: string) => (method: 'GET' | 'POST', url: string) => app.inject({ method, url, cookies: { [SESSION_COOKIE]: cookie } });

describe('inscrição no modo Pix manual', () => {
  it('cria cobrança manual_pix com BR Code e reserva de 48 h, sem chamar o Mercado Pago', async () => {
    await setSettings(MANUAL);
    const { mx2, url } = await setup();
    const res = await app.inject({ method: 'POST', url, payload: form(mx2.id) });
    expect(res.statusCode).toBe(201);
    const { registration, pixError } = res.json();
    expect(pixError).toBeNull();
    const code = registrationPixCode(registration.id);
    expect(code).toBe(registration.id.replace(/-/g, '').slice(0, 25).toUpperCase());
    expect(code).toMatch(/^[0-9A-F]{25}$/);

    expect(registration.holdExpiresAt).toBe(hours(48).toISOString());
    expect(registration.pix).toMatchObject({
      status: 'PENDING',
      amountCents: 15000,
      expiresAt: hours(48).toISOString(),
      mode: 'MANUAL_PIX',
      manual: { key: 'tesouraria@copaverao.test', name: 'ASSOCIACAO MOTOCICLISTICA', whatsapp: '5583999990000', code },
    });
    expect(registration.pix.pixCopyPaste).toBe(
      buildPixBrCode({ key: MANUAL.manualPixKey, name: MANUAL.manualPixName, city: MANUAL.manualPixCity, amountCents: 15000, txid: code }),
    );
    expect(readPixBrCode(registration.pix.pixCopyPaste)?.txid).toBe(code);
    expect(JSON.stringify(registration.pix.manual)).not.toMatch(/rafael|Menezes/i); // nada do piloto

    const payment = await db.payment.findFirstOrThrow({ where: { registrationId: registration.id } });
    expect(payment).toMatchObject({ provider: 'manual_pix', providerChargeId: registration.id, status: 'PENDING', expiresAt: hours(48) });
    expect(mp.api.createPixOrder).not.toHaveBeenCalled();
  });

  it('pedir de novo devolve o mesmo código; acompanhar não consulta o Mercado Pago', async () => {
    await setSettings(MANUAL);
    const { mx2, url } = await setup();
    const created = await app.inject({ method: 'POST', url, payload: form(mx2.id) });
    const { registration } = created.json();
    const pilot = asPilot(cookieOf(created));
    now = hours(5);
    const renewed = (await pilot('POST', `/api/registrations/${registration.id}/pix`)).json();
    expect(renewed.registration.pix.paymentId).toBe(registration.pix.paymentId);
    expect(renewed.registration.pix.pixCopyPaste).toBe(registration.pix.pixCopyPaste);
    const seen = (await pilot('GET', `/api/registrations/${registration.id}`)).json();
    expect(seen.pix).toMatchObject({ mode: 'MANUAL_PIX', manual: { code: registrationPixCode(registration.id) } });
    expect(mp.api.getOrder).not.toHaveBeenCalled();
    expect(await db.payment.count()).toBe(1);
  });

  it('reserva vencida: renovar reabre a MESMA cobrança manual com nova validade de 48 h', async () => {
    await setSettings(MANUAL);
    const { mx2, url } = await setup();
    const created = await app.inject({ method: 'POST', url, payload: form(mx2.id) });
    const { registration } = created.json();
    now = hours(49);
    const renewed = await asPilot(cookieOf(created))('POST', `/api/registrations/${registration.id}/pix`);
    expect(renewed.statusCode).toBe(200);
    const body = renewed.json();
    expect(body.pixError).toBeNull();
    expect(body.registration).toMatchObject({ status: 'PENDING_PAYMENT', holdExpiresAt: hours(48).toISOString() });
    expect(body.registration.pix).toMatchObject({ paymentId: registration.pix.paymentId, mode: 'MANUAL_PIX', expiresAt: hours(48).toISOString() });
    expect(await db.payment.count()).toBe(1);
  });

  it('organizador volta para Mercado Pago: a cobrança manual em aberto continua valendo e não é consultada', async () => {
    await setSettings(MANUAL);
    const { mx2, url } = await setup();
    const created = await app.inject({ method: 'POST', url, payload: form(mx2.id) });
    const { registration } = created.json();
    await setSettings({ paymentMode: 'MERCADO_PAGO' });
    const pilot = asPilot(cookieOf(created));
    const seen = (await pilot('GET', `/api/registrations/${registration.id}`)).json();
    expect(seen.pix).toMatchObject({ paymentId: registration.pix.paymentId, mode: 'MANUAL_PIX' });
    const renewed = (await pilot('POST', `/api/registrations/${registration.id}/pix`)).json();
    expect(renewed.registration.pix.paymentId).toBe(registration.pix.paymentId);

    // Consulta e "consulta se antiga" nunca tocam provider manual.
    const paymentId = registration.pix.paymentId as string;
    expect(await syncPayment(pixDeps(app), paymentId)).toBe('unchanged');
    await refreshPaymentIfStale(pixDeps(app), paymentId, 0);
    expect(mp.api.getOrder).not.toHaveBeenCalled();
    expect(mp.api.createPixOrder).not.toHaveBeenCalled();
    expect(await db.payment.findUniqueOrThrow({ where: { id: paymentId } })).toMatchObject({ status: 'PENDING', lastCheckedAt: null });
  });

  it('modo Mercado Pago: DTO traz mode MERCADO_PAGO e manual null; reserva de 30 min', async () => {
    const { mx2, url } = await setup();
    const { registration } = (await app.inject({ method: 'POST', url, payload: form(mx2.id) })).json();
    expect(registration.pix).toMatchObject({ mode: 'MERCADO_PAGO', manual: null });
    expect(registration.holdExpiresAt).toBe(new Date(now.getTime() + 30 * 60_000).toISOString());
  });

  it('dados do Pix manual inválidos no banco: 409 MANUAL_PIX_INVALID (não 500) ANTES de reservar a vaga', async () => {
    await setSettings({ ...MANUAL, manualPixName: 'ß'.repeat(13) }); // 26 caracteres depois da normalização
    const { mx2, url } = await setup();
    const res = await app.inject({ method: 'POST', url, payload: form(mx2.id) });
    expect(res.statusCode).toBe(409);
    expect(res.json()).toMatchObject({
      code: 'MANUAL_PIX_INVALID',
      message: 'Os dados do Pix manual estão incompletos ou inválidos. Fale com a organização do evento.',
    });
    expect(await db.registration.count()).toBe(0);
    expect(await db.user.count({ where: { email: 'rafael@mxpro.test' } })).toBe(0); // nem a conta é criada
  });

  it('renovação com dados inválidos: 409 MANUAL_PIX_INVALID antes de reservar de novo', async () => {
    await setSettings(MANUAL);
    const { mx2, url } = await setup();
    const created = await app.inject({ method: 'POST', url, payload: form(mx2.id) });
    const { registration } = created.json();
    await setSettings({ manualPixKey: null });
    await expect(createPixCharge(pixDeps(app), registration.id)).resolves.toMatchObject({ mode: 'MANUAL_PIX' }); // o Pix que vale continua
    now = hours(49);
    const renewed = await asPilot(cookieOf(created))('POST', `/api/registrations/${registration.id}/pix`);
    expect(renewed.statusCode).toBe(409);
    expect(renewed.json().code).toBe('MANUAL_PIX_INVALID');
    const reg = await db.registration.findUniqueOrThrow({ where: { id: registration.id } });
    expect(reg.holdExpiresAt?.getTime() ?? 0).toBeLessThanOrEqual(now.getTime()); // não reservou de novo
    expect(reg.status).not.toBe('CONFIRMED');
  });

  it('piloto sem e-mail (cadastrado pela secretaria) também recebe o Pix manual', async () => {
    await setSettings(MANUAL);
    const { event, mx2 } = await setup();
    const pilot = await db.user.create({ data: { name: 'Sem E-mail', role: 'PILOT' } });
    const reg = await db.registration.create({
      data: { eventId: event.id, eventCategoryId: mx2.id, pilotId: pilot.id, raceNumber: '8', bike: 'KTM', entryFeeCents: 15000, holdExpiresAt: hours(1) },
    });
    const pix = await createPixCharge(pixDeps(app), reg.id);
    expect(pix).toMatchObject({ mode: 'MANUAL_PIX', expiresAt: hours(48).toISOString() });
  });
});
