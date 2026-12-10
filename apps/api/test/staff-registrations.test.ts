import type { PrismaClient } from '@mxpro/db';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { actingAs, createUser, integrationApp, resetDb, testDb } from './db-helpers.ts';

/** Lista de inscritos, vistoria, troca de nº de largada e totais do painel (secretaria/organizador). */

let db: PrismaClient;
let app: Awaited<ReturnType<typeof integrationApp>>;
let org: Awaited<ReturnType<typeof actingAs>>;
let sec: Awaited<ReturnType<typeof actingAs>>;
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
  app = await integrationApp(db, {}, { now: () => now });
  org = await actingAs(app, db, 'ORGANIZER');
  sec = await actingAs(app, db, 'SECRETARY');
});

const minutes = (n: number) => new Date(now.getTime() + n * 60_000);
let pilots = 0;

/** Evento com MX1 e MX2, uma bateria com MX2, e inscrições em vários estados. */
async function setup() {
  const event = (
    await org('POST', '/api/events', { name: 'Etapa 2', startDate: '2027-03-13', endDate: '2027-03-13', venue: 'Pista', city: 'Lages', state: 'SC' })
  ).json();
  const mx1Cat = (await org('POST', '/api/categories', { name: 'MX1' })).json();
  const mx2Cat = (await org('POST', '/api/categories', { name: 'MX2' })).json();
  const mx1 = (await org('POST', `/api/events/${event.id}/categories`, { categoryId: mx1Cat.id, modality: 'MOTOCROSS', entryFeeCents: 15000 })).json();
  const mx2 = (await org('POST', `/api/events/${event.id}/categories`, { categoryId: mx2Cat.id, modality: 'MOTOCROSS', entryFeeCents: 15000 })).json();
  await org('POST', `/api/events/${event.id}/heats`, { name: 'Bateria 1', eventCategoryIds: [mx2.id] });

  const reg = async (ecId: string, raceNumber: string, name: string, data: Record<string, unknown>, whatsapp: string | null = null) => {
    const pilot = await createUser(db, { email: `piloto${++pilots}@mxpro.test`, role: 'PILOT', name });
    if (whatsapp) await db.user.update({ where: { id: pilot.id }, data: { whatsapp } });
    return db.registration.create({
      data: { eventId: event.id, eventCategoryId: ecId, pilotId: pilot.id, raceNumber, bike: 'Honda CRF 250F', entryFeeCents: 15000, ...data },
    });
  };
  const confirmed = { status: 'CONFIRMED', confirmedAt: now };
  const r27 = await reg(mx2.id, '27', 'Rafael Menezes', confirmed, '5583999990000');
  const r5 = await reg(mx2.id, '5', 'Gabriela Nunes', confirmed);
  const r88 = await reg(mx2.id, '88', 'Lucas Andrade', { holdExpiresAt: minutes(20) }); // aguardando Pix
  await reg(mx1.id, '14', 'Bruno Tavares', { holdExpiresAt: minutes(-5) }); // reserva vencida, não pagou
  const noSlot = await reg(mx1.id, '72', 'Marcos Veloso', { status: 'EXPIRED' }); // pagou depois do prazo
  await db.payment.create({
    data: { registrationId: noSlot.id, provider: 'seed', providerChargeId: 'p72', amountCents: 15000, status: 'PAID', paidAt: now, pixCopyPaste: 'x', expiresAt: now },
  });
  return { event, mx1, mx2, r27, r5, r88, noSlot, url: `/api/events/${event.id}/registrations` };
}

describe('lista de inscritos', () => {
  it('por nº de largada; reserva vencida sem pagamento fica de fora; "pago sem vaga" aparece', async () => {
    const { url } = await setup();
    const res = await sec('GET', url);
    expect(res.statusCode).toBe(200);
    const rows = res.json().registrations as { raceNumber: string; pilot: { name: string; email: string }; status: string; paymentReceived: boolean; category: { name: string } }[];
    expect(rows.map((r) => [r.raceNumber, r.pilot.name, r.category.name, r.status, r.paymentReceived])).toEqual([
      ['5', 'Gabriela Nunes', 'MX2', 'CONFIRMED', false],
      ['27', 'Rafael Menezes', 'MX2', 'CONFIRMED', false],
      ['72', 'Marcos Veloso', 'MX1', 'EXPIRED', true],
      ['88', 'Lucas Andrade', 'MX2', 'PENDING_PAYMENT', false],
    ]);
    expect(rows[0]!.pilot.email).toMatch(/@mxpro\.test$/); // a equipe vê o contato
    // WhatsApp do cadastro do piloto, para avisar de diferença de valor; nulo quando não informado.
    expect(res.json().registrations.map((r: { whatsapp: string | null }) => r.whatsapp)).toEqual([null, '5583999990000', null, null]);
    // A reserva vencida foi marcada como vencida ao listar.
    expect(await db.registration.count({ where: { raceNumber: '14', status: 'EXPIRED' } })).toBe(1);
  });

  it('piloto e cronometrista não veem a lista', async () => {
    const { url } = await setup();
    expect((await (await actingAs(app, db, 'PILOT'))('GET', url)).statusCode).toBe(403);
    expect((await (await actingAs(app, db, 'TIMEKEEPER'))('GET', url)).statusCode).toBe(403);
  });
});

describe('vistoria (check-in)', () => {
  it('secretaria aprova uma inscrição confirmada: registra quem e quando; voltar para pendente limpa', async () => {
    const { url, r27 } = await setup();
    const res = await sec('PATCH', `${url}/${r27.id}/inspection`, { status: 'APPROVED' });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ inspectionStatus: 'APPROVED', inspectedAt: now.toISOString(), inspectedBy: { name: 'Usuário de Teste' } });
    const back = await sec('PATCH', `${url}/${r27.id}/inspection`, { status: 'PENDING' });
    expect(back.json()).toMatchObject({ inspectionStatus: 'PENDING', inspectedAt: null, inspectedBy: null });
  });

  it('inscrição não paga não passa por vistoria; situação inválida é recusada', async () => {
    const { url, r88, r27 } = await setup();
    const res = await sec('PATCH', `${url}/${r88.id}/inspection`, { status: 'APPROVED' });
    expect(res.statusCode).toBe(409);
    expect(res.json().code).toBe('REGISTRATION_NOT_CONFIRMED');
    expect((await sec('PATCH', `${url}/${r27.id}/inspection`, { status: 'OK' })).statusCode).toBe(400);
  });

  it('inscrição de outro evento pela URL: 404', async () => {
    const { r27 } = await setup();
    const other = (await org('POST', '/api/events', { name: 'Outro', startDate: '2027-04-01', endDate: '2027-04-01', venue: 'P', city: 'Lages', state: 'SC' })).json();
    expect((await sec('PATCH', `/api/events/${other.id}/registrations/${r27.id}/inspection`, { status: 'APPROVED' })).statusCode).toBe(404);
  });
});

describe('troca do nº de largada', () => {
  it('troca com motivo e grava na auditoria quem, quando, antes e depois', async () => {
    const { url, r27 } = await setup();
    const res = await sec('PATCH', `${url}/${r27.id}/race-number`, { raceNumber: '127', reason: 'Placa nova da moto' });
    expect(res.statusCode).toBe(200);
    expect(res.json().raceNumber).toBe('127');
    const [log] = await db.auditLog.findMany();
    expect(log).toMatchObject({
      entityType: 'registration',
      entityId: r27.id,
      action: 'race_number.change',
      before: { raceNumber: '27' },
      after: { raceNumber: '127' },
      reason: 'Placa nova da moto',
    });
    expect(log!.userId).not.toBeNull();
  });

  it('o mesmo número da inscrição ou sem motivo: recusa no campo, nada muda; nº de outro piloto é aceito', async () => {
    const { url, r27 } = await setup();
    const fields = async (body: object) => {
      const res = await sec('PATCH', `${url}/${r27.id}/race-number`, body);
      expect(res.statusCode).toBe(400);
      return res.json().details;
    };
    expect((await fields({ raceNumber: '27', reason: 'Pedido do piloto' }))[0].field).toBe('raceNumber');
    expect((await fields({ raceNumber: '30' }))[0].field).toBe('reason');
    expect(await db.auditLog.count()).toBe(0);
    const same = await sec('PATCH', `${url}/${r27.id}/race-number`, { raceNumber: '88', reason: 'Pedido do piloto' });
    expect(same.statusCode).toBe(200);
    expect(same.json().raceNumber).toBe('88');
  });

  it('número de OUTRA categoria pode repetir; número de reserva vencida fica livre', async () => {
    const { url, r27 } = await setup();
    expect((await sec('PATCH', `${url}/${r27.id}/race-number`, { raceNumber: '72', reason: 'Igual ao da MX1' })).statusCode).toBe(200);
    now = minutes(30); // a reserva do 88 venceu
    expect((await sec('PATCH', `${url}/${r27.id}/race-number`, { raceNumber: '88', reason: 'Número liberado' })).statusCode).toBe(200);
  });

  it('evento cancelado não muda; piloto não troca número pela rota da equipe', async () => {
    const { event, url, r27 } = await setup();
    expect((await (await actingAs(app, db, 'PILOT'))('PATCH', `${url}/${r27.id}/race-number`, { raceNumber: '1', reason: 'Quero o 1' })).statusCode).toBe(403);
    await org('POST', `/api/events/${event.id}/cancel`, {});
    const res = await sec('PATCH', `${url}/${r27.id}/race-number`, { raceNumber: '1', reason: 'Depois de cancelar' });
    expect(res.json().code).toBe('EVENT_LOCKED');
  });
});

describe('painel do evento com inscrições reais', () => {
  it('inscritos (confirmadas + reservas no prazo), pagos, por categoria e pilotos por bateria', async () => {
    const { event, mx1, mx2 } = await setup();
    const d = (await org('GET', `/api/events/${event.id}/dashboard`)).json();
    expect(d.registrations).toEqual({ total: 3, paid: 2 });
    expect(d.registrationsByCategory).toEqual([
      { eventCategoryId: mx1.id, categoryName: 'MX1', count: 0 },
      { eventCategoryId: mx2.id, categoryName: 'MX2', count: 3 },
    ]);
    expect(d.upcomingHeats[0]).toMatchObject({ name: 'Bateria 1', pilotCount: 3, status: 'READY' }); // grid opcional
  });
});
