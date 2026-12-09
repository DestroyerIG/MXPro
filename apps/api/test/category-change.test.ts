import type { PrismaClient } from '@mxpro/db';
import type { RegistrationStatus, StaffRegistrationDto } from '@mxpro/shared';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createPixCharge, syncPayment } from '../src/payments/pix.service.ts';
import { pixDeps } from '../src/routes/payments.ts';
import { actingAs, createUser, integrationApp, resetDb, testDb } from './db-helpers.ts';
import { MP_ENV, connectSellerAccount, fakeOAuth, fakeOrders } from './mp-fakes.ts';

/** Troca de categoria pelo organizador e a diferença de valor (Pix da diferença, baixa manual, devolução). */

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

const REASON = { reason: 'Piloto se inscreveu na categoria errada' };

/**
 * Evento com MX2 (R$ 150), MX1 (R$ 200), Feminino (R$ 100) e 65cc (grátis) e uma inscrição na MX2.
 * Confirmada = paga R$ 150 por baixa manual; aguardando = com Pix do Mercado Pago em aberto.
 */
async function setup({ status = 'CONFIRMED' as RegistrationStatus } = {}) {
  const organizer = await actingAs(app, db, 'ORGANIZER');
  const event = (
    await organizer('POST', '/api/events', { name: 'Copa Verão - Etapa 2', startDate: '2027-03-13', endDate: '2027-03-13', venue: 'Pista', city: 'Lages', state: 'SC' })
  ).json();
  const category = async (name: string, entryFeeCents: number, maxEntries: number | null = null) => {
    const cat = (await organizer('POST', '/api/categories', { name })).json();
    return (await organizer('POST', `/api/events/${event.id}/categories`, { categoryId: cat.id, modality: 'MOTOCROSS', entryFeeCents, maxEntries })).json();
  };
  const mx2 = await category('MX2', 15000);
  const mx1 = await category('MX1', 20000);
  const fem = await category('Feminino', 10000);
  const free = await category('65cc', 0);
  const pilot = await createUser(db, { email: 'rafael@mxpro.test', role: 'PILOT', name: 'Rafael Menezes' });
  const confirmed = status === 'CONFIRMED';
  const registration = await db.registration.create({
    data: {
      eventId: event.id,
      eventCategoryId: mx2.id,
      pilotId: pilot.id,
      raceNumber: '27',
      bike: 'Honda CRF 250F',
      entryFeeCents: 15000,
      status,
      holdExpiresAt: confirmed ? null : new Date(now.getTime() + 30 * 60_000),
      confirmedAt: confirmed ? now : null,
    },
  });
  if (confirmed) {
    await db.payment.create({
      data: { registrationId: registration.id, provider: 'manual', providerChargeId: registration.id, amountCents: 15000, status: 'PAID', pixCopyPaste: '', expiresAt: now, paidAt: now },
    });
  }
  const base = `/api/events/${event.id}/registrations/${registration.id}`;
  const change = (eventCategoryId: string, as = organizer) => as('PATCH', `${base}/category`, { eventCategoryId, ...REASON });
  return { organizer, event, mx2, mx1, fem, free, pilot, registration, base, change };
}

const dto = (res: { json: () => unknown }) => res.json() as StaffRegistrationDto;

describe('troca de categoria', () => {
  it('para categoria mais cara: valor novo, saldo positivo e auditoria com antes/depois', async () => {
    const { mx1, registration, change } = await setup();
    const res = await change(mx1.id);
    expect(res.statusCode).toBe(200);
    expect(dto(res)).toMatchObject({ category: { id: mx1.id, name: 'MX1' }, status: 'CONFIRMED', entryFeeCents: 20000, balanceCents: 5000, differencePix: null });
    const log = await db.auditLog.findFirstOrThrow({ where: { entityId: registration.id, action: 'registration.category.change' } });
    expect(log).toMatchObject({
      reason: REASON.reason,
      before: { categoryName: 'MX2', entryFeeCents: 15000 },
      after: { categoryName: 'MX1', entryFeeCents: 20000 },
    });
  });

  it('para categoria mais barata: saldo negativo (a devolver)', async () => {
    const { fem, change } = await setup();
    expect(dto(await change(fem.id))).toMatchObject({ entryFeeCents: 10000, balanceCents: -5000 });
  });

  it('aguardando pagamento: o Pix antigo sai de "em aberto" e o novo sai com o preço da categoria nova', async () => {
    const { mx1, registration, change } = await setup({ status: 'PENDING_PAYMENT' });
    const old = await createPixCharge(pixDeps(app), registration.id);
    expect(old.amountCents).toBe(15000);
    expect(dto(await change(mx1.id))).toMatchObject({ status: 'PENDING_PAYMENT', entryFeeCents: 20000, balanceCents: null });
    expect((await db.payment.findUniqueOrThrow({ where: { id: old.paymentId } })).status).toBe('EXPIRED');
    const renewed = await createPixCharge(pixDeps(app), registration.id);
    expect(renewed.amountCents).toBe(20000);
  });

  it('aguardando pagamento para categoria gratuita: confirma (não há o que pagar)', async () => {
    const { free, change } = await setup({ status: 'PENDING_PAYMENT' });
    expect(dto(await change(free.id))).toMatchObject({ status: 'CONFIRMED', entryFeeCents: 0, balanceCents: 0 });
  });

  it('recusas: mesma categoria, categoria de outro evento, piloto já na categoria, categoria lotada, tempo lançado', async () => {
    const { organizer, event, mx2, mx1, fem, pilot, registration, change } = await setup();
    const field = async (eventCategoryId: string) => {
      const res = await change(eventCategoryId);
      expect(res.statusCode).toBe(400);
      return res.json().details[0];
    };
    expect(await field(mx2.id)).toEqual({ field: 'eventCategoryId', message: 'O piloto já está nesta categoria.' });
    expect(await field('019a0000-0000-7000-8000-000000000000')).toMatchObject({ field: 'eventCategoryId' });

    await db.registration.create({
      data: { eventId: event.id, eventCategoryId: mx1.id, pilotId: pilot.id, raceNumber: '27', bike: 'KTM', entryFeeCents: 20000, status: 'CONFIRMED', confirmedAt: now },
    });
    const twice = await change(mx1.id);
    expect(twice.statusCode).toBe(409);
    expect(twice.json().code).toBe('PILOT_ALREADY_REGISTERED');

    await db.eventCategory.update({ where: { id: fem.id }, data: { maxEntries: 1 } });
    const other = await createUser(db, { email: 'outro@mxpro.test', role: 'PILOT' });
    await db.registration.create({
      data: { eventId: event.id, eventCategoryId: fem.id, pilotId: other.id, raceNumber: '5', bike: 'KTM', entryFeeCents: 10000, status: 'CONFIRMED', confirmedAt: now },
    });
    expect((await change(fem.id)).json().code).toBe('CATEGORY_FULL');

    const user = await db.user.findFirstOrThrow({ where: { role: 'ORGANIZER' } });
    await db.enduroStageTime.create({ data: { eventCategoryId: mx2.id, day: '2027-03-13', registrationId: registration.id, specialKey: 'es_aaaaaaa1', timeMs: 60_000, createdById: user.id } });
    const raced = await organizer('PATCH', `/api/events/${event.id}/registrations/${registration.id}/category`, { eventCategoryId: mx1.id, ...REASON });
    expect(raced.json().code).toBe('REGISTRATION_HAS_TIMES');
    expect((await db.registration.findUniqueOrThrow({ where: { id: registration.id } })).eventCategoryId).toBe(mx2.id);
  });

  it('só o organizador troca a categoria; a secretaria recebe 403', async () => {
    const { mx1, change } = await setup();
    const secretary = await actingAs(app, db, 'SECRETARY');
    expect((await change(mx1.id, secretary)).statusCode).toBe(403);
  });
});

describe('diferença a pagar (categoria mais cara)', () => {
  it('Pix da diferença: valor do saldo, vale 48 h, mesmo Pix ao pedir de novo; pago, o saldo zera e a inscrição segue confirmada', async () => {
    const { organizer, mx1, registration, base, change } = await setup();
    await change(mx1.id);
    const res = await organizer('POST', `${base}/difference-pix`);
    expect(res.statusCode).toBe(200);
    const pix = dto(res).differencePix!;
    expect(pix).toMatchObject({ amountCents: 5000, pixCopyPaste: expect.stringContaining('PIX') });
    expect(new Date(pix.expiresAt).getTime() - now.getTime()).toBe(48 * 3_600_000);
    expect(mp.created.at(-1)!.input).toMatchObject({ amountCents: 5000, expiresInMinutes: 48 * 60, externalReference: registration.id });
    expect(dto(await organizer('POST', `${base}/difference-pix`)).differencePix!.paymentId).toBe(pix.paymentId);
    expect(mp.created).toHaveLength(1);

    mp.set(mp.last(), 'processed', 'accredited');
    expect(await syncPayment(pixDeps(app), pix.paymentId)).toBe('paid');
    const list = (await organizer('GET', `/api/events/${(await db.registration.findUniqueOrThrow({ where: { id: registration.id } })).eventId}/registrations`)).json();
    expect(list.registrations[0]).toMatchObject({ status: 'CONFIRMED', balanceCents: 0, differencePix: null });
  });

  it('estorno do Pix da diferença não cancela a inscrição: o saldo volta', async () => {
    const { organizer, mx1, registration, base, change } = await setup();
    await change(mx1.id);
    const pix = dto(await organizer('POST', `${base}/difference-pix`)).differencePix!;
    mp.set(mp.last(), 'processed', 'accredited');
    await syncPayment(pixDeps(app), pix.paymentId);
    mp.set(mp.last(), 'refunded', 'refunded');
    expect(await syncPayment(pixDeps(app), pix.paymentId)).toBe('refunded');
    expect((await db.registration.findUniqueOrThrow({ where: { id: registration.id } })).status).toBe('CONFIRMED');
  });

  it('sem saldo a pagar: 409 NO_DIFFERENCE', async () => {
    const { organizer, base } = await setup();
    const res = await organizer('POST', `${base}/difference-pix`);
    expect(res.statusCode).toBe(409);
    expect(res.json().code).toBe('NO_DIFFERENCE');
  });

  it('diferença recebida por fora: o Pix do Mercado Pago em aberto vence e a baixa vira pagamento manual da diferença', async () => {
    const { organizer, mx1, registration, base, change } = await setup();
    await change(mx1.id);
    const pix = dto(await organizer('POST', `${base}/difference-pix`)).differencePix!;
    const secretary = await actingAs(app, db, 'SECRETARY');
    const res = await secretary('POST', `${base}/difference-received`, { reason: 'Pagou em dinheiro' });
    expect(res.statusCode).toBe(200);
    expect(dto(res)).toMatchObject({ balanceCents: 0, differencePix: null });
    expect((await db.payment.findUniqueOrThrow({ where: { id: pix.paymentId } })).status).toBe('EXPIRED');
    const manual = await db.payment.findFirstOrThrow({ where: { registrationId: registration.id, provider: 'manual', purpose: 'CATEGORY_DIFFERENCE' } });
    expect(manual).toMatchObject({ status: 'PAID', amountCents: 5000 });
    expect(await db.auditLog.count({ where: { entityId: registration.id, action: 'registration.difference.manual', reason: 'Pagou em dinheiro' } })).toBe(1);
    expect((await secretary('POST', `${base}/difference-received`, { reason: 'De novo' })).json().code).toBe('NO_DIFFERENCE');
  });

  it('Pix manual: o Pix da diferença é BR Code na chave do organizador; o comprovante conferido o marca pago', async () => {
    const { organizer, mx1, base, change } = await setup();
    await db.settings.create({
      data: { id: 1, brandName: 'MXPro', primaryColor: '#E4572E', paymentMode: 'MANUAL_PIX', manualPixKey: 'a@b.com', manualPixName: 'Fulano', manualPixCity: 'Recife' },
    });
    await change(mx1.id);
    const pix = dto(await organizer('POST', `${base}/difference-pix`)).differencePix!;
    expect(pix.pixCopyPaste).toMatch(/^000201/);
    expect(mp.created).toHaveLength(0);
    expect(dto(await organizer('POST', `${base}/difference-received`, { reason: 'Comprovante conferido' }))).toMatchObject({ balanceCents: 0, differencePix: null });
    expect((await db.payment.findUniqueOrThrow({ where: { id: pix.paymentId } })).status).toBe('PAID');
  });
});

describe('diferença a devolver (categoria mais barata)', () => {
  it('organizador registra a devolução: saldo zera, devolvido guardado e auditado; de novo, 409', async () => {
    const { organizer, fem, registration, base, change } = await setup();
    await change(fem.id);
    const res = await organizer('POST', `${base}/difference-refunded`, { reason: 'Devolvido por Pix' });
    expect(res.statusCode).toBe(200);
    expect(dto(res)).toMatchObject({ balanceCents: 0 });
    expect((await db.registration.findUniqueOrThrow({ where: { id: registration.id } })).refundedCents).toBe(5000);
    const log = await db.auditLog.findFirstOrThrow({ where: { entityId: registration.id, action: 'registration.difference.refund' } });
    expect(log).toMatchObject({ reason: 'Devolvido por Pix', after: { amountCents: 5000, refundedCents: 5000 } });
    expect((await organizer('POST', `${base}/difference-refunded`, { reason: 'De novo' })).json().code).toBe('NO_REFUND');
    expect((await organizer('POST', `${base}/difference-pix`)).json().code).toBe('NO_DIFFERENCE');
  });

  it('secretaria não registra devolução (403)', async () => {
    const { fem, base, change } = await setup();
    await change(fem.id);
    const secretary = await actingAs(app, db, 'SECRETARY');
    expect((await secretary('POST', `${base}/difference-refunded`, { reason: 'Devolvido' })).statusCode).toBe(403);
  });
});
