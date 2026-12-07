import type { PrismaClient } from '@mxpro/db';
import type { RegistrationStatus } from '@mxpro/shared';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { hmac, manifest } from '../src/payments/mercadopago/webhook-signature.ts';
import { createPixCharge } from '../src/payments/pix.service.ts';
import { pixDeps } from '../src/routes/payments.ts';
import { actingAs, createUser, integrationApp, resetDb, testDb } from './db-helpers.ts';
import { MP_ENV, MP_WEBHOOK_SECRET, connectSellerAccount, fakeOAuth, fakeOrders } from './mp-fakes.ts';

/** Baixa manual do pagamento pela equipe (qualquer forma de recebimento), auditada. */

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

const minutes = (n: number) => new Date(now.getTime() + n * 60_000);
const REASON = { reason: 'Comprovante conferido' };

/** Evento com MX2 (R$ 150) e uma inscrição; devolve a equipe já logada. */
async function setup({ maxEntries = null as number | null, hold = minutes(30) as Date | null, status = 'PENDING_PAYMENT' as RegistrationStatus } = {}) {
  const organizer = await actingAs(app, db, 'ORGANIZER');
  const event = (
    await organizer('POST', '/api/events', { name: 'Copa Verão - Etapa 2', startDate: '2027-03-13', endDate: '2027-03-13', venue: 'Pista', city: 'Lages', state: 'SC' })
  ).json();
  const cat = (await organizer('POST', '/api/categories', { name: 'MX2' })).json();
  const ec = (await organizer('POST', `/api/events/${event.id}/categories`, { categoryId: cat.id, modality: 'MOTOCROSS', entryFeeCents: 15000, maxEntries })).json();
  const pilot = await createUser(db, { email: 'rafael@mxpro.test', role: 'PILOT', name: 'Rafael Menezes' });
  const registration = await db.registration.create({
    data: { eventId: event.id, eventCategoryId: ec.id, pilotId: pilot.id, raceNumber: '27', bike: 'Honda CRF 250F', entryFeeCents: 15000, holdExpiresAt: hold, status },
  });
  const url = `/api/events/${event.id}/registrations/${registration.id}/confirm-payment`;
  return { organizer, event, ec, pilot, registration, url };
}

const state = async (id: string) => {
  const r = await db.registration.findUniqueOrThrow({ where: { id }, include: { payments: { orderBy: { createdAt: 'asc' } } } });
  return { reg: r.status, hold: r.holdExpiresAt, payments: r.payments.map((p) => [p.provider, p.status]) };
};

describe('baixa manual', () => {
  it('confirma inscrição aguardando pagamento: a cobrança em aberto vira PAGA, com auditoria', async () => {
    const { organizer, registration, url } = await setup();
    await db.settings.create({
      data: { id: 1, brandName: 'MXPro', primaryColor: '#E4572E', paymentMode: 'MANUAL_PIX', manualPixKey: 'a@b.com', manualPixName: 'Fulano', manualPixCity: 'Recife' },
    });
    const pix = await createPixCharge(pixDeps(app), registration.id);
    expect(pix.mode).toBe('MANUAL_PIX');

    const res = await organizer('POST', url, { reason: '  Comprovante conferido  ' });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ id: registration.id, status: 'CONFIRMED', paymentReceived: true, holdExpiresAt: null });
    expect(await state(registration.id)).toEqual({ reg: 'CONFIRMED', hold: null, payments: [['manual_pix', 'PAID']] });
    const reg = await db.registration.findUniqueOrThrow({ where: { id: registration.id } });
    expect(reg.confirmedAt?.toISOString()).toBe(now.toISOString());
    const paid = await db.payment.findUniqueOrThrow({ where: { id: pix.paymentId } });
    expect(paid.paidAt?.toISOString()).toBe(now.toISOString());

    const [log, ...more] = await db.auditLog.findMany({ where: { entityId: registration.id } });
    expect(more).toHaveLength(0);
    expect(log).toMatchObject({
      entityType: 'registration',
      action: 'registration.payment.manual',
      reason: 'Comprovante conferido',
      before: { status: 'PENDING_PAYMENT', paymentId: pix.paymentId },
      after: { status: 'CONFIRMED', paymentId: pix.paymentId, provider: 'manual_pix', amountCents: 15000 },
    });
    expect(log!.userId).not.toBeNull();
  });

  it('sem cobrança (dinheiro na secretaria): cria pagamento "manual" PAGO; a SECRETARIA também pode', async () => {
    const { registration, url } = await setup();
    const secretary = await actingAs(app, db, 'SECRETARY');
    const res = await secretary('POST', url, REASON);
    expect(res.statusCode).toBe(200);
    expect(await state(registration.id)).toEqual({ reg: 'CONFIRMED', hold: null, payments: [['manual', 'PAID']] });
    const payment = await db.payment.findFirstOrThrow({ where: { registrationId: registration.id } });
    expect(payment).toMatchObject({ providerChargeId: registration.id, amountCents: 15000, pixCopyPaste: '' });
  });

  it('Pix do Mercado Pago em aberto vira PAGO; aviso posterior do Mercado Pago não desfaz', async () => {
    const { organizer, registration, url } = await setup();
    await createPixCharge(pixDeps(app), registration.id);
    expect((await organizer('POST', url, REASON)).statusCode).toBe(200);
    expect(await state(registration.id)).toMatchObject({ reg: 'CONFIRMED', payments: [['mercadopago', 'PAID']] });

    const orderId = mp.last();
    mp.set(orderId, 'canceled', 'expired');
    const requestId = 'req-expirou';
    const ts = String(Math.floor(now.getTime() / 1000));
    const hook = await app.inject({
      method: 'POST',
      url: `/api/payments/mercadopago/webhook?data.id=${orderId}&type=order`,
      headers: { 'x-signature': `ts=${ts},v1=${hmac(manifest(orderId, requestId, ts), MP_WEBHOOK_SECRET)}`, 'x-request-id': requestId },
      payload: { type: 'order', data: { id: orderId } },
    });
    expect(hook.statusCode).toBe(200);
    expect(await state(registration.id)).toMatchObject({ reg: 'CONFIRMED', payments: [['mercadopago', 'PAID']] });
  });

  it('webhook com o id de uma cobrança manual não encontra pagamento (não toca provider manual)', async () => {
    const { organizer, registration, url } = await setup();
    await organizer('POST', url, REASON);
    const dataId = registration.id; // providerChargeId da cobrança "manual"
    const requestId = 'req-manual';
    const ts = String(Math.floor(now.getTime() / 1000));
    const hook = await app.inject({
      method: 'POST',
      url: `/api/payments/mercadopago/webhook?data.id=${dataId}&type=order`,
      headers: { 'x-signature': `ts=${ts},v1=${hmac(manifest(dataId, requestId, ts), MP_WEBHOOK_SECRET)}`, 'x-request-id': requestId },
      payload: { type: 'order', data: { id: dataId } },
    });
    expect(hook.statusCode).toBe(200);
    expect(mp.api.getOrder).not.toHaveBeenCalled();
    expect(await state(registration.id)).toMatchObject({ reg: 'CONFIRMED', payments: [['manual', 'PAID']] });
  });

  it('confirma inscrição VENCIDA se ainda há vaga e o número está livre', async () => {
    const { organizer, registration, url } = await setup({ maxEntries: 2, hold: null, status: 'EXPIRED' });
    expect((await organizer('POST', url, REASON)).statusCode).toBe(200);
    expect(await state(registration.id)).toEqual({ reg: 'CONFIRMED', hold: null, payments: [['manual', 'PAID']] });
  });

  it('reserva vencida ainda marcada como aguardando é tratada como vencida (precisa de vaga)', async () => {
    const { organizer, event, ec, registration, url } = await setup({ maxEntries: 1, hold: minutes(-1) });
    const other = await createUser(db, { email: 'outro@mxpro.test', role: 'PILOT' });
    await db.registration.create({
      data: { eventId: event.id, eventCategoryId: ec.id, pilotId: other.id, raceNumber: '99', bike: 'KTM', entryFeeCents: 15000, status: 'CONFIRMED', confirmedAt: now },
    });
    const res = await organizer('POST', url, REASON);
    expect(res.statusCode).toBe(409);
    expect(res.json()).toMatchObject({ code: 'NO_SLOT', message: 'Não há mais vaga ou o número foi ocupado nesta categoria.' });
    expect(await state(registration.id)).toMatchObject({ reg: 'PENDING_PAYMENT', payments: [] }); // nada muda (transação desfeita)
  });

  it('recusa VENCIDA sem vaga ou com o número ocupado, sem confirmar nem criar pagamento', async () => {
    const { organizer, event, ec, registration, url } = await setup({ hold: null, status: 'EXPIRED' });
    const other = await createUser(db, { email: 'outro@mxpro.test', role: 'PILOT' });
    const taker = await db.registration.create({
      data: { eventId: event.id, eventCategoryId: ec.id, pilotId: other.id, raceNumber: '27', bike: 'KTM', entryFeeCents: 15000, holdExpiresAt: minutes(30) },
    });
    const taken = await organizer('POST', url, REASON);
    expect(taken.statusCode).toBe(409);
    expect(taken.json().code).toBe('NO_SLOT');

    await db.registration.update({ where: { id: taker.id }, data: { raceNumber: '99' } });
    await db.eventCategory.update({ where: { id: ec.id }, data: { maxEntries: 1 } });
    const full = await organizer('POST', url, REASON);
    expect(full.statusCode).toBe(409);
    expect(full.json().code).toBe('NO_SLOT');

    expect(await state(registration.id)).toEqual({ reg: 'EXPIRED', hold: null, payments: [] });
    expect(await db.auditLog.count({ where: { action: 'registration.payment.manual' } })).toBe(0);
  });

  it('"pago sem vaga" (vencida com Pix pago): confirma sem criar outro pagamento', async () => {
    const { organizer, registration, url } = await setup({ hold: null, status: 'EXPIRED' });
    await db.payment.create({
      data: { registrationId: registration.id, provider: 'mercadopago', providerChargeId: 'ORD-PAGO', amountCents: 15000, status: 'PAID', pixCopyPaste: 'x', expiresAt: now, paidAt: now },
    });
    expect((await organizer('POST', url, REASON)).statusCode).toBe(200);
    expect(await state(registration.id)).toEqual({ reg: 'CONFIRMED', hold: null, payments: [['mercadopago', 'PAID']] });
  });

  it('recusa confirmada e cancelada (409)', async () => {
    const { organizer, registration, url } = await setup();
    await db.registration.update({ where: { id: registration.id }, data: { status: 'CONFIRMED', confirmedAt: now, holdExpiresAt: null } });
    const confirmed = await organizer('POST', url, REASON);
    expect(confirmed.statusCode).toBe(409);
    expect(confirmed.json()).toMatchObject({ code: 'ALREADY_CONFIRMED', message: 'Esta inscrição já está confirmada.' });

    await db.registration.update({ where: { id: registration.id }, data: { status: 'CANCELED' } });
    const canceled = await organizer('POST', url, REASON);
    expect(canceled.statusCode).toBe(409);
    expect(canceled.json().code).toBe('REGISTRATION_CANCELED');
    expect(await db.payment.count()).toBe(0);
  });

  it('exige motivo (3 a 200); PILOTO 403; sem login 401; inscrição de outro evento 404', async () => {
    const { organizer, registration, url } = await setup();
    for (const body of [{}, { reason: '  a ' }, { reason: 'x'.repeat(201) }]) {
      const res = await organizer('POST', url, body);
      expect(res.statusCode).toBe(400);
      expect(res.json().details[0].field).toBe('reason');
    }
    const pilot = await actingAs(app, db, 'PILOT');
    expect((await pilot('POST', url, REASON)).statusCode).toBe(403);
    expect((await app.inject({ method: 'POST', url, payload: REASON })).statusCode).toBe(401);
    const otherEvent = (
      await organizer('POST', '/api/events', { name: 'Outra', startDate: '2027-04-10', endDate: '2027-04-10', venue: 'P', city: 'C', state: 'SC' })
    ).json();
    const wrong = await organizer('POST', `/api/events/${otherEvent.id}/registrations/${registration.id}/confirm-payment`, REASON);
    expect(wrong.statusCode).toBe(404);
    expect((await state(registration.id)).reg).toBe('PENDING_PAYMENT');
  });

  it('duas baixas ao mesmo tempo: uma confirma, a outra recebe 409', async () => {
    const { organizer, registration, url } = await setup();
    const secretary = await actingAs(app, db, 'SECRETARY');
    const results = await Promise.all([organizer('POST', url, REASON), secretary('POST', url, REASON)]);
    expect(results.map((r) => r.statusCode).sort()).toEqual([200, 409]);
    expect(await state(registration.id)).toEqual({ reg: 'CONFIRMED', hold: null, payments: [['manual', 'PAID']] });
    expect(await db.auditLog.count({ where: { action: 'registration.payment.manual' } })).toBe(1);
  });
});
