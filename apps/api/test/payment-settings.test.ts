import type { PrismaClient } from '@mxpro/db';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { PASSWORD, createUser, integrationApp, resetDb, testDb } from './db-helpers.ts';

const COOKIE = 'mxpro_session';
let db: PrismaClient;
let app: Awaited<ReturnType<typeof integrationApp>>;

beforeAll(() => {
  db = testDb();
});
afterAll(async () => {
  await db.$disconnect();
});
beforeEach(async () => {
  await app?.close();
  await resetDb(db);
  app = await integrationApp(db);
});

async function sessionAs(role: 'ORGANIZER' | 'SECRETARY') {
  const email = `${role.toLowerCase()}@mxpro.test`;
  await createUser(db, { email, role });
  const res = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { email, password: PASSWORD } });
  return res.cookies.find((c) => c.name === COOKIE)!.value;
}
const get = (token?: string) =>
  app.inject({ method: 'GET', url: '/api/settings/payment', ...(token ? { cookies: { [COOKIE]: token } } : {}) });
const put = (token: string | undefined, payload: unknown) =>
  app.inject({ method: 'PUT', url: '/api/settings/payment', payload: payload as object, ...(token ? { cookies: { [COOKIE]: token } } : {}) });

const MANUAL = {
  paymentMode: 'MANUAL_PIX',
  manualPixKey: 'pix@exemplo.com.br',
  manualPixName: 'Clube Trilha Sul',
  manualPixCity: 'Joao Pessoa',
  manualPixWhatsapp: '5583999990000',
  serviceFeePercentBp: 0,
  serviceFeeFixedCents: 0,
};

describe('GET /api/settings/payment', () => {
  it('sem configuração salva, devolve Mercado Pago e dados vazios', async () => {
    const res = await get(await sessionAs('ORGANIZER'));
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({
      paymentMode: 'MERCADO_PAGO', manualPixKey: null, manualPixName: null, manualPixCity: null, manualPixWhatsapp: null,
      serviceFeePercentBp: 0, serviceFeeFixedCents: 0,
    });
  });

  it('devolve os valores salvos', async () => {
    const token = await sessionAs('ORGANIZER');
    await put(token, MANUAL);
    expect((await get(token)).json()).toEqual(MANUAL);
  });

  it('secretaria: 403; anônimo: 401', async () => {
    expect((await get(await sessionAs('SECRETARY'))).statusCode).toBe(403);
    expect((await get()).statusCode).toBe(401);
  });
});

describe('PUT /api/settings/payment', () => {
  it('taxa do Mercado Pago: salva percentual e fixo, mantém ao salvar só o modo, recusa fora do limite', async () => {
    const token = await sessionAs('ORGANIZER');
    const res = await put(token, { paymentMode: 'MERCADO_PAGO', serviceFeePercentBp: 99, serviceFeeFixedCents: 40 });
    expect(res.json()).toMatchObject({ serviceFeePercentBp: 99, serviceFeeFixedCents: 40 });
    expect((await put(token, { paymentMode: 'MERCADO_PAGO' })).json()).toMatchObject({ serviceFeePercentBp: 99, serviceFeeFixedCents: 40 });
    const tooHigh = await put(token, { paymentMode: 'MERCADO_PAGO', serviceFeePercentBp: 2001, serviceFeeFixedCents: -1 });
    expect(tooHigh.statusCode).toBe(400);
    expect(tooHigh.json().details).toEqual([
      { field: 'serviceFeePercentBp', message: 'Use no máximo 20%.' },
      { field: 'serviceFeeFixedCents', message: 'O valor fixo não pode ser negativo.' },
    ]);
    expect((await put(token, { paymentMode: 'MERCADO_PAGO', serviceFeePercentBp: 0.5 })).statusCode).toBe(400);
  });

  it('organizador salva o Pix manual e grava auditoria com antes/depois', async () => {
    const token = await sessionAs('ORGANIZER');
    const res = await put(token, MANUAL);
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual(MANUAL);
    expect(await db.settings.count()).toBe(1);
    const logs = await db.auditLog.findMany({ where: { action: 'settings.payment.update' } });
    expect(logs).toHaveLength(1);
    expect(logs[0]!.before).toMatchObject({ paymentMode: 'MERCADO_PAGO' });
    expect(logs[0]!.after).toMatchObject({ paymentMode: 'MANUAL_PIX', manualPixKey: MANUAL.manualPixKey });
    expect(logs[0]!.userId).toBeTruthy();
  });

  it('MANUAL_PIX sem chave, nome ou cidade: 400 e nada é gravado', async () => {
    const token = await sessionAs('ORGANIZER');
    const res = await put(token, { paymentMode: 'MANUAL_PIX' });
    expect(res.statusCode).toBe(400);
    expect(res.json().details).toEqual([
      { field: 'manualPixKey', message: 'Informe a chave Pix.' },
      { field: 'manualPixName', message: 'Informe o nome do recebedor.' },
      { field: 'manualPixCity', message: 'Informe a cidade.' },
    ]);
    expect(await db.settings.count()).toBe(0);
    expect(await db.auditLog.count()).toBe(0);
  });

  it('campos acima do limite e WhatsApp inválido: 400', async () => {
    const token = await sessionAs('ORGANIZER');
    expect((await put(token, { ...MANUAL, manualPixName: 'x'.repeat(26) })).statusCode).toBe(400);
    expect((await put(token, { ...MANUAL, manualPixWhatsapp: '83999990000' })).statusCode).toBe(400);
  });

  it('voltar para Mercado Pago mantém os dados do Pix e preserva a marca', async () => {
    const token = await sessionAs('ORGANIZER');
    await app.inject({
      method: 'PUT', url: '/api/settings/branding', cookies: { [COOKIE]: token },
      payload: { brandName: 'TRILHA SUL', primaryColor: '#1C7ED6' },
    });
    await put(token, MANUAL);
    const res = await put(token, { ...MANUAL, paymentMode: 'MERCADO_PAGO' });
    expect(res.json()).toEqual({ ...MANUAL, paymentMode: 'MERCADO_PAGO' });
    expect((await db.settings.findUniqueOrThrow({ where: { id: 1 } })).brandName).toBe('TRILHA SUL');
    expect(await db.settings.count()).toBe(1);
  });

  it('PUT parcial: campo omitido mantém o salvo; null ou "" limpa', async () => {
    const token = await sessionAs('ORGANIZER');
    await put(token, MANUAL);
    const kept = await put(token, { paymentMode: 'MERCADO_PAGO' });
    expect(kept.json()).toEqual({ ...MANUAL, paymentMode: 'MERCADO_PAGO' });
    // Voltar a MANUAL_PIX sem reenviar os dados reaproveita os salvos.
    expect((await put(token, { paymentMode: 'MANUAL_PIX' })).json()).toEqual(MANUAL);
    const cleared = await put(token, { paymentMode: 'MERCADO_PAGO', manualPixWhatsapp: '', manualPixName: null });
    expect(cleared.json()).toMatchObject({ manualPixWhatsapp: null, manualPixName: null, manualPixKey: MANUAL.manualPixKey });
    // Agora falta o nome: MANUAL_PIX sem reenviá-lo é recusado.
    const res = await put(token, { paymentMode: 'MANUAL_PIX' });
    expect(res.statusCode).toBe(400);
    expect(res.json().details).toEqual([{ field: 'manualPixName', message: 'Informe o nome do recebedor.' }]);
  });

  it('chave inválida e normalização de CPF/e-mail', async () => {
    const token = await sessionAs('ORGANIZER');
    const bad = await put(token, { ...MANUAL, manualPixKey: '(83) 99999-0000' });
    expect(bad.statusCode).toBe(400);
    expect(bad.json().details[0].field).toBe('manualPixKey');
    expect(bad.json().details[0].message).toContain('Chave Pix inválida.');
    const ok = await put(token, { ...MANUAL, manualPixKey: '123.456.789-01' });
    expect(ok.json().manualPixKey).toBe('12345678901');
    expect((await put(token, { ...MANUAL, manualPixName: '😀' })).statusCode).toBe(400);
  });

  it('secretaria: 403; anônimo: 401', async () => {
    expect((await put(await sessionAs('SECRETARY'), MANUAL)).statusCode).toBe(403);
    expect((await put(undefined, MANUAL)).statusCode).toBe(401);
    expect(await db.settings.count()).toBe(0);
  });
});
