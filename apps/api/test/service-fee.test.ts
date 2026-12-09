import type { PrismaClient } from '@mxpro/db';
import type { StaffRegistrationDto } from '@mxpro/shared';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createPixCharge, syncPayment } from '../src/payments/pix.service.ts';
import { pixDeps } from '../src/routes/payments.ts';
import { actingAs, createUser, integrationApp, resetDb, testDb } from './db-helpers.ts';
import { MP_ENV, connectSellerAccount, fakeOAuth, fakeOrders } from './mp-fakes.ts';

/** Taxa do Mercado Pago repassada ao piloto, por dentro (pedido do contratante, 09/12/2026). */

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

const BRAND = { id: 1, brandName: 'MXPro', primaryColor: '#E4572E' };
/** 0,99%: R$ 150 → R$ 151,50; R$ 200 → R$ 202,00; R$ 50 → R$ 50,50. */
const FEE = { serviceFeePercentBp: 99, serviceFeeFixedCents: 0 };
const MANUAL = { paymentMode: 'MANUAL_PIX' as const, manualPixKey: 'a@b.com', manualPixName: 'Fulano', manualPixCity: 'Recife' };

/** Evento com MX2 (R$ 150) e MX1 (R$ 200) e uma inscrição aguardando pagamento na MX2. */
async function setup() {
  const organizer = await actingAs(app, db, 'ORGANIZER');
  const event = (
    await organizer('POST', '/api/events', { name: 'Copa Verão - Etapa 2', startDate: '2027-03-13', endDate: '2027-03-13', venue: 'Pista', city: 'Lages', state: 'SC' })
  ).json();
  const category = async (name: string, entryFeeCents: number) => {
    const cat = (await organizer('POST', '/api/categories', { name })).json();
    return (await organizer('POST', `/api/events/${event.id}/categories`, { categoryId: cat.id, modality: 'MOTOCROSS', entryFeeCents })).json();
  };
  const mx2 = await category('MX2', 15000);
  const mx1 = await category('MX1', 20000);
  await db.event.update({ where: { id: event.id }, data: { status: 'PUBLISHED' } });
  const pilot = await createUser(db, { email: 'rafael@mxpro.test', role: 'PILOT', name: 'Rafael Menezes' });
  const registration = await db.registration.create({
    data: { eventId: event.id, eventCategoryId: mx2.id, pilotId: pilot.id, raceNumber: '27', bike: 'Honda', entryFeeCents: 15000, holdExpiresAt: new Date(now.getTime() + 30 * 60_000) },
  });
  const base = `/api/events/${event.id}/registrations/${registration.id}`;
  return { organizer, event, mx2, mx1, registration, base };
}

describe('taxa do Mercado Pago', () => {
  it('página pública mostra a taxa de cada categoria', async () => {
    await db.settings.create({ data: { ...BRAND, ...FEE } });
    const { event } = await setup();
    const body = (await app.inject({ method: 'GET', url: `/api/public/events/${event.id}` })).json();
    expect(body.categories.map((c: { name: string; serviceFeeCents: number }) => [c.name, c.serviceFeeCents])).toEqual([
      ['MX1', 200],
      ['MX2', 150],
    ]);
  });

  it('Pix da inscrição cobra valor + taxa; pago, confirma e o saldo fica zerado (a taxa não conta)', async () => {
    await db.settings.create({ data: { ...BRAND, ...FEE } });
    const { organizer, event, registration } = await setup();
    const pix = await createPixCharge(pixDeps(app), registration.id);
    expect(pix).toMatchObject({ amountCents: 15150, feeCents: 150 });
    expect(mp.created.at(-1)!.input.amountCents).toBe(15150);
    mp.set(mp.last(), 'processed', 'accredited');
    expect(await syncPayment(pixDeps(app), pix.paymentId)).toBe('paid');
    const row = (await organizer('GET', `/api/events/${event.id}/registrations`)).json().registrations[0] as StaffRegistrationDto;
    expect(row).toMatchObject({ status: 'CONFIRMED', entryFeeCents: 15000, balanceCents: 0 });
  });

  it('Pix da diferença de categoria também cobra a taxa, e pedir de novo devolve o mesmo Pix', async () => {
    await db.settings.create({ data: { ...BRAND, ...FEE } });
    const { organizer, mx1, registration, base } = await setup();
    const pix = await createPixCharge(pixDeps(app), registration.id);
    mp.set(mp.last(), 'processed', 'accredited');
    await syncPayment(pixDeps(app), pix.paymentId);
    await organizer('PATCH', `${base}/category`, { eventCategoryId: mx1.id, reason: 'Categoria errada' });

    const res = await organizer('POST', `${base}/difference-pix`);
    expect((res.json() as StaffRegistrationDto).differencePix).toMatchObject({ amountCents: 5050, feeCents: 50 });
    expect(mp.created.at(-1)!.input.amountCents).toBe(5050);
    await organizer('POST', `${base}/difference-pix`);
    expect(mp.created).toHaveLength(2);

    const diff = (res.json() as StaffRegistrationDto).differencePix!;
    mp.set(mp.last(), 'processed', 'accredited');
    expect(await syncPayment(pixDeps(app), diff.paymentId)).toBe('paid');
    const list = (await organizer('GET', `${base.split('/registrations/')[0]}/registrations`)).json().registrations[0] as StaffRegistrationDto;
    expect(list).toMatchObject({ entryFeeCents: 20000, balanceCents: 0 });
  });

  it('Pix manual não cobra taxa (inscrição e página pública)', async () => {
    await db.settings.create({ data: { ...BRAND, ...FEE, ...MANUAL } });
    const { event, registration } = await setup();
    const body = (await app.inject({ method: 'GET', url: `/api/public/events/${event.id}` })).json();
    expect(body.categories.every((c: { serviceFeeCents: number }) => c.serviceFeeCents === 0)).toBe(true);
    expect(await createPixCharge(pixDeps(app), registration.id)).toMatchObject({ amountCents: 15000, feeCents: 0 });
  });

  it('sem taxa configurada: valor da inscrição, taxa zero', async () => {
    const { registration } = await setup();
    expect(await createPixCharge(pixDeps(app), registration.id)).toMatchObject({ amountCents: 15000, feeCents: 0 });
  });
});
