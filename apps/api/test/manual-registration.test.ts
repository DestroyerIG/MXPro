import type { PrismaClient } from '@mxpro/db';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { actingAs, createUser, integrationApp, resetDb, testDb } from './db-helpers.ts';

/** Inscrição manual (secretaria, sem Pix) e busca de pilotos. */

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

async function setup(opts: { maxEntries?: number } = {}) {
  const event = (
    await org('POST', '/api/events', { name: 'Etapa 2', startDate: '2027-03-13', endDate: '2027-03-13', venue: 'Pista', city: 'Lages', state: 'SC' })
  ).json();
  const cat = (await org('POST', '/api/categories', { name: 'Enduro Pro' })).json();
  const ec = (
    await org('POST', `/api/events/${event.id}/categories`, { categoryId: cat.id, modality: 'MOTOCROSS', entryFeeCents: 15000, ...(opts.maxEntries ? { maxEntries: opts.maxEntries } : {}) })
  ).json();
  return { event, ec, url: `/api/events/${event.id}/registrations/manual` };
}
const body = (ecId: string, pilot: object, extra: Record<string, unknown> = {}) => ({
  pilot,
  eventCategoryId: ecId,
  raceNumber: '27',
  bike: 'Honda CRF 250F',
  paperConsent: true,
  ...extra,
});

describe('inscrição manual: piloto novo', () => {
  for (const withEmail of [true, false]) {
    it(`${withEmail ? 'com' : 'sem'} e-mail: confirma na hora, sem Pix, com termo em papel e auditoria`, async () => {
      const { ec, url } = await setup();
      const res = await sec('POST', url, body(ec.id, { name: 'Rafael Menezes', ...(withEmail ? { email: 'Rafael@Gmail.com' } : {}) }));
      expect(res.statusCode).toBe(201);
      const dto = res.json();
      expect(dto).toMatchObject({ status: 'CONFIRMED', source: 'MANUAL', raceNumber: '27', paymentReceived: false });
      expect(dto.pilot.email).toBe(withEmail ? 'rafael@gmail.com' : null);

      const reg = await db.registration.findUniqueOrThrow({ where: { id: dto.id } });
      expect(reg.confirmedAt).toEqual(now);
      expect(await db.payment.count()).toBe(0);

      const user = await db.user.findUniqueOrThrow({ where: { id: reg.pilotId } });
      expect(user).toMatchObject({ role: 'PILOT', passwordHash: null, name: 'Rafael Menezes' });

      const secUser = await db.user.findFirstOrThrow({ where: { role: 'SECRETARY' } });
      const consents = await db.consent.findMany({ where: { userId: user.id } });
      expect(consents.map((c) => c.kind).sort()).toEqual(['LIABILITY_WAIVER', 'PRIVACY_POLICY']);
      expect(consents.every((c) => c.method === 'PAPER' && c.recordedById === secUser.id)).toBe(true);

      const audits = await db.auditLog.findMany({ where: { action: 'registration.manual_create' } });
      expect(audits).toHaveLength(1);
      expect(audits[0]).toMatchObject({ entityId: dto.id, userId: secUser.id });
    });
  }

  it('WhatsApp opcional: gravado normalizado quando informado; vazio = sem número; inválido recusa no campo', async () => {
    const { ec, url } = await setup();
    const withPhone = await sec('POST', url, body(ec.id, { name: 'Rafael Menezes' }, { whatsapp: '(83) 99999-0000' }));
    expect(withPhone.statusCode).toBe(201);
    expect(withPhone.json().whatsapp).toBe('5583999990000');
    const blank = await sec('POST', url, body(ec.id, { name: 'Gabriela Nunes' }, { whatsapp: '', raceNumber: '28' }));
    expect(blank.statusCode).toBe(201);
    expect(blank.json().whatsapp).toBeNull();
    const bad = await sec('POST', url, body(ec.id, { name: 'Lucas Andrade' }, { whatsapp: '123', raceNumber: '29' }));
    expect(bad.statusCode).toBe(400);
    expect(bad.json().details).toEqual([{ field: 'whatsapp', message: 'Informe o WhatsApp com DDD, ex.: (83) 99999-0000.' }]);
  });

  it('piloto existente: WhatsApp informado atualiza o cadastro; em branco mantém o que ele tinha', async () => {
    const { ec, url } = await setup();
    const pilot = await createUser(db, { email: 'rafael@mxpro.test', role: 'PILOT', name: 'Rafael Menezes' });
    await db.user.update({ where: { id: pilot.id }, data: { whatsapp: '5583999990000' } });
    const blank = await sec('POST', url, body(ec.id, { existingPilotId: pilot.id }, { whatsapp: '' }));
    expect(blank.json().whatsapp).toBe('5583999990000');

    const ec2 = (await org('POST', `/api/events/${ec.eventId}/categories`, { categoryId: (await org('POST', '/api/categories', { name: 'MX2' })).json().id, modality: 'MOTOCROSS', entryFeeCents: 0 })).json();
    const changed = await sec('POST', url, body(ec2.id, { existingPilotId: pilot.id }, { whatsapp: '(83) 98888-1111' }));
    expect(changed.statusCode).toBe(201);
    expect(changed.json().whatsapp).toBe('5583988881111');
  });

  it('e-mail vazio vale como ausente (cria sem e-mail)', async () => {
    const { ec, url } = await setup();
    const res = await sec('POST', url, body(ec.id, { name: 'Rafael Menezes', email: '' }));
    expect(res.statusCode).toBe(201);
    expect(res.json().pilot.email).toBeNull();
  });

  it('e-mail que já existe: 409 PILOT_EMAIL_EXISTS com o id do dono', async () => {
    const { ec, url } = await setup();
    const owner = await createUser(db, { email: 'dono@mxpro.test', role: 'PILOT', name: 'Dono do E-mail' });
    const res = await sec('POST', url, body(ec.id, { name: 'Outro Nome', email: 'DONO@mxpro.test' }));
    expect(res.statusCode).toBe(409);
    expect(res.json()).toMatchObject({ code: 'PILOT_EMAIL_EXISTS', details: { pilotId: owner.id } });
    expect(await db.registration.count()).toBe(0);
    expect(await db.user.count({ where: { name: 'Outro Nome' } })).toBe(0);
  });

  it('validação por campo, em português (400 VALIDATION_ERROR)', async () => {
    const { ec, url } = await setup();
    const noName = await sec('POST', url, body(ec.id, { email: 'a@b.com' }));
    expect(noName.statusCode).toBe(400);
    expect(noName.json().details).toEqual([{ field: 'pilot.name', message: 'Informe o nome do piloto.' }]);
    const badEmail = await sec('POST', url, body(ec.id, { name: 'Rafael Menezes', email: 'xx' }));
    expect(badEmail.json().details).toEqual([{ field: 'pilot.email', message: 'Informe um e-mail válido.' }]);
  });
});

describe('inscrição manual: piloto existente', () => {
  it('reusa o pilotId e grava só o termo', async () => {
    const { ec, url } = await setup();
    const pilot = await createUser(db, { email: 'piloto@mxpro.test', role: 'PILOT', name: 'Gabriela Nunes' });
    const res = await sec('POST', url, body(ec.id, { existingPilotId: pilot.id }));
    expect(res.statusCode).toBe(201);
    expect(res.json().pilot.id).toBe(pilot.id);
    const consents = await db.consent.findMany({ where: { userId: pilot.id } });
    expect(consents.map((c) => c.kind)).toEqual(['LIABILITY_WAIVER']);
    expect(consents[0]!.method).toBe('PAPER');
    expect(await db.user.count({ where: { role: 'PILOT' } })).toBe(1);
  });

  it('id que não é de piloto responde 400 no campo; piloto já inscrito na categoria responde 409', async () => {
    const { ec, url } = await setup();
    const staffUser = await db.user.findFirstOrThrow({ where: { role: 'SECRETARY' } });
    const bad = await sec('POST', url, body(ec.id, { existingPilotId: staffUser.id }));
    expect(bad.statusCode).toBe(400);
    expect(bad.json().details).toEqual([{ field: 'pilot.existingPilotId', message: 'Piloto não encontrado.' }]);

    const pilot = await createUser(db, { email: 'piloto@mxpro.test', role: 'PILOT', name: 'Gabriela Nunes' });
    expect((await sec('POST', url, body(ec.id, { existingPilotId: pilot.id }))).statusCode).toBe(201);
    const dup = await sec('POST', url, body(ec.id, { existingPilotId: pilot.id }, { raceNumber: '28' }));
    expect(dup.statusCode).toBe(409);
    expect(dup.json().code).toBe('ALREADY_REGISTERED');
  });
});

describe('inscrição manual: regras de vaga, número e evento', () => {
  it('número repetido na categoria é aceito para outro piloto (a pista diferencia pelo nome)', async () => {
    const { ec, url } = await setup();
    expect((await sec('POST', url, body(ec.id, { name: 'Rafael Menezes' }))).statusCode).toBe(201);
    expect((await sec('POST', url, body(ec.id, { name: 'Lucas Andrade' }))).statusCode).toBe(201);
    expect(await db.registration.count({ where: { eventCategoryId: ec.id, raceNumber: '27' } })).toBe(2);
  });

  it('categoria lotada: 409 CATEGORY_FULL', async () => {
    const { ec, url } = await setup({ maxEntries: 1 });
    expect((await sec('POST', url, body(ec.id, { name: 'Rafael Menezes' }))).statusCode).toBe(201);
    const res = await sec('POST', url, body(ec.id, { name: 'Lucas Andrade' }, { raceNumber: '28' }));
    expect(res.statusCode).toBe(409);
    expect(res.json().code).toBe('CATEGORY_FULL');
  });

  it('evento cancelado: 409 EVENT_LOCKED', async () => {
    const { event, ec, url } = await setup();
    await db.event.update({ where: { id: event.id }, data: { status: 'CANCELED' } });
    const res = await sec('POST', url, body(ec.id, { name: 'Rafael Menezes' }));
    expect(res.statusCode).toBe(409);
    expect(res.json().code).toBe('EVENT_LOCKED');
  });

  it('exige a confirmação do termo em papel', async () => {
    const { ec, url } = await setup();
    const res = await sec('POST', url, body(ec.id, { name: 'Rafael Menezes' }, { paperConsent: false }));
    expect(res.statusCode).toBe(400);
    expect(res.json().details[0].field).toBe('paperConsent');
  });

  it('a lista da equipe traz source', async () => {
    const { event, ec, url } = await setup();
    await sec('POST', url, body(ec.id, { name: 'Rafael Menezes' }));
    const list = (await sec('GET', `/api/events/${event.id}/registrations`)).json().registrations;
    expect(list.map((r: { source: string }) => r.source)).toEqual(['MANUAL']);
  });
});

describe('permissões', () => {
  it('piloto e cronometrista recebem 403 nas duas rotas; organizador pode', async () => {
    const { ec, url } = await setup();
    for (const role of ['PILOT', 'TIMEKEEPER'] as const) {
      const as = await actingAs(app, db, role);
      expect((await as('POST', url, body(ec.id, { name: 'Rafael Menezes' }))).statusCode).toBe(403);
      expect((await as('GET', '/api/pilots?search=ra')).statusCode).toBe(403);
    }
    expect((await org('POST', url, body(ec.id, { name: 'Rafael Menezes' }))).statusCode).toBe(201);
  });
});

describe('busca de pilotos', () => {
  it('menos de 2 caracteres: 400 no campo search', async () => {
    const res = await sec('GET', '/api/pilots?search=a');
    expect(res.statusCode).toBe(400);
    expect(res.json().details).toEqual([{ field: 'search', message: 'Digite ao menos 2 letras para buscar.' }]);
    expect((await sec('GET', '/api/pilots')).statusCode).toBe(400);
  });

  it('acha por parte do nome, sem acento e sem diferenciar maiúsculas; e-mail mascarado; só pilotos', async () => {
    const jose = await createUser(db, { email: 'rafael@gmail.com', role: 'PILOT', name: 'José Antônio Ribeiro' });
    await createUser(db, { email: 'jose.staff@mxpro.test', role: 'TIMEKEEPER', name: 'José Cronometrista' });
    await createUser(db, { email: 'outro@mxpro.test', role: 'PILOT', name: 'Maria Souza' });
    const { ec, url } = await setup();
    await sec('POST', url, body(ec.id, { existingPilotId: jose.id }, { raceNumber: '42' }));

    for (const q of ['JOSE', 'antonio', 'osé ant']) {
      const res = await sec('GET', `/api/pilots?search=${encodeURIComponent(q)}`);
      expect(res.statusCode).toBe(200);
      expect(res.json().pilots).toEqual([{ id: jose.id, name: 'José Antônio Ribeiro', emailMasked: 'r***@gmail.com', lastRaceNumber: '42' }]);
    }
  });

  it('piloto sem e-mail: emailMasked nulo; no máximo 20 resultados', async () => {
    await db.user.create({ data: { name: 'Sem Email Silva', role: 'PILOT' } });
    expect((await sec('GET', '/api/pilots?search=sem%20email')).json().pilots).toMatchObject([{ name: 'Sem Email Silva', emailMasked: null, lastRaceNumber: null }]);
    await db.user.createMany({ data: Array.from({ length: 25 }, (_, i) => ({ name: `Piloto Teste ${String(i).padStart(2, '0')}`, role: 'PILOT' as const })) });
    const res = await sec('GET', '/api/pilots?search=piloto%20teste');
    expect(res.json().pilots).toHaveLength(20);
  });

  it('curingas do LIKE são tratados como texto', async () => {
    await createUser(db, { email: 'a@mxpro.test', role: 'PILOT', name: 'Ana Lima' });
    expect((await sec('GET', '/api/pilots?search=%25%25')).json().pilots).toEqual([]);
  });
});

describe('inscrição pública vs. piloto cadastrado pela secretaria', () => {
  const account = (email: string) => ({ name: 'Rafael Menezes', email, password: 'senha-forte-123', acceptPrivacy: true });

  it('e-mail de piloto sem senha: 400 em account.email com a mensagem da organização', async () => {
    const { event, ec } = await setup();
    await db.event.update({ where: { id: event.id }, data: { status: 'PUBLISHED', registrationOpensAt: new Date('2027-01-15T12:00:00Z'), registrationClosesAt: new Date('2027-03-11T02:59:00Z') } });
    await db.user.create({ data: { name: 'Cadastrado Manual', email: 'manual@mxpro.test', role: 'PILOT' } });
    const res = await app.inject({
      method: 'POST',
      url: `/api/public/events/${event.id}/registrations`,
      payload: { eventCategoryId: ec.id, raceNumber: '9', bike: 'Honda CRF 250F', whatsapp: '83999990000', acceptWaiver: true, account: account('manual@mxpro.test') },
    });
    expect(res.statusCode).toBe(400);
    expect(res.json().details).toEqual([{ field: 'account.email', message: 'Este e-mail já foi cadastrado pela organização. Procure a secretaria.' }]);
  });

  it('e-mail de quem já tem conta com senha: mensagem de sempre (regressão)', async () => {
    const { event, ec } = await setup();
    await db.event.update({ where: { id: event.id }, data: { status: 'PUBLISHED', registrationOpensAt: new Date('2027-01-15T12:00:00Z'), registrationClosesAt: new Date('2027-03-11T02:59:00Z') } });
    await createUser(db, { email: 'conta@mxpro.test', role: 'PILOT' });
    const res = await app.inject({
      method: 'POST',
      url: `/api/public/events/${event.id}/registrations`,
      payload: { eventCategoryId: ec.id, raceNumber: '9', bike: 'Honda CRF 250F', whatsapp: '83999990000', acceptWaiver: true, account: account('conta@mxpro.test') },
    });
    expect(res.statusCode).toBe(400);
    expect(res.json().details).toEqual([{ field: 'account.email', message: 'Já existe uma conta com este e-mail. Entre com ela para se inscrever.' }]);
  });
});
