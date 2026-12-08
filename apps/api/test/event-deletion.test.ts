import { randomUUID } from 'node:crypto';
import type { PrismaClient } from '@mxpro/db';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { actingAs, integrationApp, resetDb, testDb } from './db-helpers.ts';

/** Exclusão do evento com tudo o que ele tem (ADR 0011). */

let db: PrismaClient;
let app: Awaited<ReturnType<typeof integrationApp>>;
let org: Awaited<ReturnType<typeof actingAs>>;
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
});

const NAME = 'Copa Verão de Motocross - Etapa 2';
const UNKNOWN_ID = '019a8f00-0000-7000-8000-0000000000aa';

async function createEvent(patch: object = {}) {
  const res = await org('POST', '/api/events', {
    name: NAME,
    startDate: '2027-03-13',
    endDate: '2027-03-13',
    venue: 'Pista Terra Vermelha',
    city: 'Campo Largo',
    state: 'PR',
    ...patch,
  });
  expect(res.statusCode).toBe(201);
  return res.json() as { id: string; name: string };
}

/** Evento de campeonato com tudo: inscrição manual (com termo), Pix, bateria com grid e passagens, tempos e grid do
 * enduro, resultado oficial e patrocinador. */
async function fullEvent() {
  const champ = (await org('POST', '/api/championships', { name: 'Copa Verão', season: 2027 })).json();
  const event = await createEvent({ championshipId: champ.id, stageNumber: 1 });
  const cat = (await org('POST', '/api/categories', { name: 'MX2' })).json();
  const ec = (await org('POST', `/api/events/${event.id}/categories`, { categoryId: cat.id, modality: 'MOTOCROSS', entryFeeCents: 15000 })).json();
  const heat = (await org('POST', `/api/events/${event.id}/heats`, { name: 'Bateria 1', eventCategoryIds: [ec.id] })).json();
  const reg = await org('POST', `/api/events/${event.id}/registrations/manual`, {
    pilot: { name: 'Rafael Menezes', email: 'rafael@mxpro.test' },
    eventCategoryId: ec.id,
    raceNumber: '27',
    bike: 'Honda CRF 250F',
    paperConsent: true,
  });
  expect(reg.statusCode).toBe(201);
  const registrationId = reg.json().id as string;
  const pilotId = (await db.registration.findUniqueOrThrow({ where: { id: registrationId } })).pilotId;
  const orgUser = await db.user.findFirstOrThrow({ where: { role: 'ORGANIZER' } });

  await db.payment.create({
    data: { registrationId, provider: 'seed', providerChargeId: 'ORD-1', amountCents: 15000, status: 'PAID', paidAt: now, pixCopyPaste: 'pix', expiresAt: now },
  });
  await db.payment.create({
    data: { registrationId, provider: 'seed', providerChargeId: 'ORD-2', amountCents: 15000, pixCopyPaste: 'pix', expiresAt: now },
  });
  await db.gridPosition.create({ data: { heatId: heat.id, registrationId, position: 1 } });
  for (const type of ['HEAT_START', 'LAP_PASS'] as const) {
    await db.timingEvent.create({
      data: {
        id: randomUUID(),
        heatId: heat.id,
        registrationId: type === 'LAP_PASS' ? registrationId : null,
        type,
        deviceTimestamp: new Date('2027-03-13T13:00:00Z'),
        source: 'MANUAL',
        deviceId: 'tablet-1',
        createdById: orgUser.id,
      },
    });
  }
  await db.enduroStageTime.create({
    data: { eventCategoryId: ec.id, day: '2027-03-13', registrationId, specialKey: 'es_aaaa0001', timeMs: 61_000, createdById: orgUser.id },
  });
  await db.enduroStartList.create({
    data: {
      eventCategoryId: ec.id,
      day: new Date('2027-03-13T00:00:00Z'),
      method: 'RACE_NUMBER',
      firstStartAt: new Date('2027-03-13T12:00:00Z'),
      intervalSeconds: 60,
      ridersPerSlot: 1,
      positions: { create: [{ registrationId, position: 1, startAt: new Date('2027-03-13T12:00:00Z') }] },
    },
  });
  await db.officialResult.create({
    data: { eventId: event.id, eventCategoryId: ec.id, day: '2027-03-13', revision: 1, officializedAt: now, officializedById: orgUser.id, eventCount: 2, snapshot: {} },
  });
  await db.eventSponsor.create({ data: { eventId: event.id, name: 'Loja', logoUrl: 'https://x.test/logo.png', position: 1 } });
  await db.eventLogo.create({
    data: { eventId: event.id, contentType: 'image/png', data: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), sizeBytes: 8, sha256: 'a'.repeat(64), updatedById: orgUser.id },
  });
  return { champ, event, cat, ec, heat, registrationId, pilotId };
}

describe('GET /api/events/:id/deletion-summary', () => {
  it('conta tudo o que vai ser apagado', async () => {
    const { event } = await fullEvent();
    const res = await org('GET', `/api/events/${event.id}/deletion-summary`);
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({
      eventName: NAME,
      categories: 1,
      heats: 1,
      registrations: 1,
      payments: 2,
      paidPayments: 1,
      pendingPayments: 1,
      timingEvents: 2,
      enduroTimes: 1,
      officialResults: 1,
      championshipName: 'Copa Verão',
    });
  });

  it('Pix manual vencido (fica PENDING) não conta como pagamento pendente; o que ainda vale conta', async () => {
    const event = await createEvent();
    const cat = (await org('POST', '/api/categories', { name: 'MX2' })).json();
    const ec = (await org('POST', `/api/events/${event.id}/categories`, { categoryId: cat.id, modality: 'MOTOCROSS', entryFeeCents: 15000 })).json();
    const registrationIds: string[] = [];
    for (const raceNumber of ['1', '2']) {
      const reg = await org('POST', `/api/events/${event.id}/registrations/manual`, {
        pilot: { name: `Piloto ${raceNumber}` },
        eventCategoryId: ec.id,
        raceNumber,
        bike: 'Honda CRF 250F',
        paperConsent: true,
      });
      registrationIds.push(reg.json().id as string);
    }
    const [stale, valid] = registrationIds as [string, string];
    const charge = (registrationId: string, expiresAt: Date) => ({
      registrationId,
      provider: 'manual_pix',
      providerChargeId: registrationId,
      amountCents: 15000,
      pixCopyPaste: 'pix',
      expiresAt,
    });
    await db.payment.create({ data: charge(stale, new Date(now.getTime() - 60_000)) });
    await db.payment.create({ data: charge(valid, new Date(now.getTime() + 60_000)) });
    expect((await org('GET', `/api/events/${event.id}/deletion-summary`)).json()).toMatchObject({ payments: 2, pendingPayments: 1 });
  });

  it('evento vazio e avulso: zeros e sem campeonato; inexistente: 404; secretaria: 403', async () => {
    const event = await createEvent();
    expect((await org('GET', `/api/events/${event.id}/deletion-summary`)).json()).toMatchObject({ categories: 0, payments: 0, championshipName: null });
    expect((await org('GET', `/api/events/${UNKNOWN_ID}/deletion-summary`)).statusCode).toBe(404);
    const sec = await actingAs(app, db, 'SECRETARY');
    expect((await sec('GET', `/api/events/${event.id}/deletion-summary`)).statusCode).toBe(403);
  });
});

describe('DELETE /api/events/:id', () => {
  it('exclui evento vazio', async () => {
    const event = await createEvent();
    expect((await org('DELETE', `/api/events/${event.id}`, { confirmName: NAME })).statusCode).toBe(204);
    expect(await db.event.count()).toBe(0);
  });

  it('exclui evento publicado com tudo (inclusive a logo); consentimento e usuários ficam; campeonato e catálogo também', async () => {
    const { champ, event, cat, pilotId } = await fullEvent();
    expect((await org('POST', `/api/events/${event.id}/publish`)).statusCode).toBe(200);

    const res = await org('DELETE', `/api/events/${event.id}`, { confirmName: `  ${NAME} ` });
    expect(res.statusCode).toBe(204);

    const counts = await Promise.all([
      db.event.count(),
      db.eventCategory.count(),
      db.heat.count(),
      db.heatCategory.count(),
      db.registration.count(),
      db.payment.count(),
      db.gridPosition.count(),
      db.timingEvent.count(),
      db.enduroStageTime.count(),
      db.enduroStartList.count(),
      db.enduroStartPosition.count(),
      db.officialResult.count(),
      db.raceConfigVersion.count(),
      db.eventSponsor.count(),
      db.eventLogo.count(),
    ]);
    expect(counts.every((n) => n === 0)).toBe(true);

    const consents = await db.consent.findMany({ where: { userId: pilotId } });
    expect(consents.map((c) => c.kind).sort()).toEqual(['LIABILITY_WAIVER', 'PRIVACY_POLICY']);
    expect(consents.every((c) => c.registrationId === null)).toBe(true);
    expect(await db.user.count({ where: { id: pilotId } })).toBe(1);
    expect(await db.championship.count({ where: { id: champ.id } })).toBe(1);
    expect(await db.category.count({ where: { id: cat.id } })).toBe(1);
  });

  it('grava a auditoria com o resumo, o status e as datas', async () => {
    const { event, ec, registrationId, pilotId } = await fullEvent();
    const waiver = await db.consent.findFirstOrThrow({ where: { registrationId } });
    await org('DELETE', `/api/events/${event.id}`, { confirmName: NAME });
    const orgUser = await db.user.findFirstOrThrow({ where: { role: 'ORGANIZER' } });
    const audit = await db.auditLog.findFirstOrThrow({ where: { action: 'event.delete' } });
    expect(audit).toMatchObject({ entityType: 'event', entityId: event.id, userId: orgUser.id });
    expect(audit.before).toMatchObject({
      eventName: NAME,
      registrations: 1,
      payments: 2,
      timingEvents: 2,
      championshipName: 'Copa Verão',
      status: 'DRAFT',
      startDate: '2027-03-13',
      endDate: '2027-03-13',
      // Rastro LGPD: de qual inscrição/categoria era o termo que ficou sem vínculo.
      consents: [{ id: waiver.id, userId: pilotId, registrationId, raceNumber: '27', eventCategoryId: ec.id, categoryName: 'MX2' }],
    });
  });

  it('id do evento em maiúsculas na URL: exclui normalmente', async () => {
    const { event } = await fullEvent();
    const res = await org('DELETE', `/api/events/${event.id.toUpperCase()}`, { confirmName: NAME });
    expect(res.statusCode).toBe(204);
    expect(await db.event.count()).toBe(0);
    expect(await db.timingEvent.count()).toBe(0);
  });

  it('o cache do ao vivo é limpo com o id em minúsculas, mesmo com a URL em maiúsculas', async () => {
    const { event } = await fullEvent();
    const forget = vi.spyOn(app.live, 'forgetEvent');
    const res = await org('DELETE', `/api/events/${event.id.toUpperCase()}`, { confirmName: NAME });
    expect(res.statusCode).toBe(204);
    expect(forget).toHaveBeenCalledTimes(1);
    expect(forget.mock.calls[0]?.[0]).toBe(event.id.toLowerCase());
  });

  it('nome errado ou com maiúsculas diferentes: 400 e nada apagado; sem nome: 400 de validação', async () => {
    const event = await createEvent();
    for (const confirmName of ['Outro evento', NAME.toUpperCase()]) {
      const res = await org('DELETE', `/api/events/${event.id}`, { confirmName });
      expect(res.statusCode).toBe(400);
      expect(res.json()).toEqual({ code: 'EVENT_NAME_MISMATCH', message: 'Digite o nome do evento exatamente como aparece para confirmar.' });
    }
    const missing = await org('DELETE', `/api/events/${event.id}`, {});
    expect(missing.statusCode).toBe(400);
    expect(missing.json().code).toBe('VALIDATION_ERROR');
    expect(await db.event.count()).toBe(1);
    expect(await db.auditLog.count({ where: { action: 'event.delete' } })).toBe(0);
  });

  it('secretaria: 403; inexistente: 404', async () => {
    const event = await createEvent();
    const sec = await actingAs(app, db, 'SECRETARY');
    expect((await sec('DELETE', `/api/events/${event.id}`, { confirmName: NAME })).statusCode).toBe(403);
    const res = await org('DELETE', `/api/events/${UNKNOWN_ID}`, { confirmName: NAME });
    expect(res.statusCode).toBe(404);
    expect(res.json().code).toBe('EVENT_NOT_FOUND');
  });

  it('dois cliques ao mesmo tempo: um exclui, o outro recebe 404', async () => {
    const { event } = await fullEvent();
    const results = await Promise.all([
      org('DELETE', `/api/events/${event.id}`, { confirmName: NAME }),
      org('DELETE', `/api/events/${event.id}`, { confirmName: NAME }),
    ]);
    expect(results.map((r) => r.statusCode).sort()).toEqual([204, 404]);
    expect(await db.auditLog.count({ where: { action: 'event.delete' } })).toBe(1);
  });

  it('só apaga o evento pedido (o outro fica com tudo)', async () => {
    const { event } = await fullEvent();
    const other = await createEvent({ name: 'Outra etapa' });
    const cat = await db.category.create({ data: { name: 'MX1' } });
    await db.eventCategory.create({ data: { eventId: other.id, categoryId: cat.id, modality: 'MOTOCROSS', entryFeeCents: 100 } });
    await org('DELETE', `/api/events/${event.id}`, { confirmName: NAME });
    expect(await db.event.findMany({ select: { id: true } })).toEqual([{ id: other.id }]);
    expect(await db.eventCategory.count()).toBe(1);
  });
});

describe('tabelas append-only fora da exclusão do evento', () => {
  it('DELETE e UPDATE diretos continuam bloqueados, mesmo com a chave de outro evento ligada', async () => {
    const { event } = await fullEvent();
    await expect(db.timingEvent.deleteMany({})).rejects.toThrow(/append-only/);
    await expect(db.enduroStageTime.deleteMany({})).rejects.toThrow(/append-only/);

    // Chave ligada para OUTRO evento: as linhas deste continuam protegidas.
    await expect(
      db.$transaction(async (tx) => {
        await tx.$executeRaw`SELECT set_config('mxpro.purge_event', ${UNKNOWN_ID}, true)`;
        await tx.timingEvent.deleteMany({});
      }),
    ).rejects.toThrow(/append-only/);

    // Chave do próprio evento: UPDATE continua proibido.
    await expect(
      db.$transaction(async (tx) => {
        await tx.$executeRaw`SELECT set_config('mxpro.purge_event', ${event.id}, true)`;
        await tx.timingEvent.updateMany({ data: { deviceId: 'outro' } });
      }),
    ).rejects.toThrow(/append-only/);
    await expect(
      db.$transaction(async (tx) => {
        await tx.$executeRaw`SELECT set_config('mxpro.purge_event', ${event.id}, true)`;
        await tx.enduroStageTime.updateMany({ data: { timeMs: 1 } });
      }),
    ).rejects.toThrow(/append-only/);

    expect(await db.timingEvent.count()).toBe(2);
    expect(await db.enduroStageTime.count()).toBe(1);
  });

  it('a chave vale só na transação: depois dela, DELETE volta a ser bloqueado', async () => {
    const { event } = await fullEvent();
    await db.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('mxpro.purge_event', ${event.id}, true)`;
    });
    await expect(db.timingEvent.deleteMany({})).rejects.toThrow(/append-only/);
  });

  it('o vínculo do termo com a inscrição não sai por UPDATE comum nem com a chave de outro evento', async () => {
    const { event, registrationId } = await fullEvent();
    await expect(db.consent.updateMany({ where: { registrationId }, data: { registrationId: null } })).rejects.toThrow(/excluir o evento/);
    const other = await createEvent({ name: 'Outra etapa' });
    await expect(
      db.$transaction(async (tx) => {
        await tx.$executeRaw`SELECT set_config('mxpro.purge_event', ${other.id}, true)`;
        await tx.consent.updateMany({ where: { registrationId }, data: { registrationId: null } });
      }),
    ).rejects.toThrow(/excluir o evento/);
    expect(await db.consent.count({ where: { registrationId } })).toBe(1);
    // A exclusão do próprio evento solta o vínculo.
    expect((await org('DELETE', `/api/events/${event.id}`, { confirmName: NAME })).statusCode).toBe(204);
    expect(await db.consent.count({ where: { kind: 'LIABILITY_WAIVER', registrationId: null } })).toBe(1);
  });

  it('termo de responsabilidade novo continua exigindo inscrição', async () => {
    const pilot = await db.user.create({ data: { name: 'Piloto', role: 'PILOT' } });
    await expect(db.consent.create({ data: { userId: pilot.id, kind: 'LIABILITY_WAIVER', documentVersion: '2026-11' } })).rejects.toThrow();
  });
});
