import { describe, expect, it } from 'vitest';
import { createManualRegistrationSchema, createRegistrationSchema, formatWhatsapp, normalizeWhatsapp } from './registrations.js';

const base = { eventCategoryId: '0190f0f0-0000-7000-8000-000000000001', raceNumber: '27', bike: 'Honda CRF 250F', paperConsent: true };
const issues = (pilot: unknown) => {
  const r = createManualRegistrationSchema.safeParse({ ...base, pilot });
  return r.success ? [] : r.error.issues.map((i) => [i.path.join('.'), i.message]);
};

describe('createManualRegistrationSchema', () => {
  it('piloto novo sem nome: erro em pilot.name, em português', () => {
    expect(issues({ email: 'a@b.com' })).toEqual([['pilot.name', 'Informe o nome do piloto.']]);
  });

  it('e-mail inválido aponta pilot.email', () => {
    expect(issues({ name: 'Rafael Menezes', email: 'nao-e-email' })).toEqual([['pilot.email', 'Informe um e-mail válido.']]);
  });

  it('piloto existente com id inválido aponta pilot.existingPilotId', () => {
    expect(issues({ existingPilotId: 'abc' })).toEqual([['pilot.existingPilotId', 'Piloto inválido.']]);
  });

  it('e-mail vazio (ou só espaços) vale como ausente', () => {
    for (const email of ['', '   ']) {
      const r = createManualRegistrationSchema.parse({ ...base, pilot: { name: 'Rafael Menezes', email } });
      expect(r.pilot).toEqual({ name: 'Rafael Menezes' });
    }
  });

  it('e-mail é normalizado e piloto existente passa', () => {
    expect(createManualRegistrationSchema.parse({ ...base, pilot: { name: 'Rafael', email: ' R@Gmail.COM ' } }).pilot).toEqual({ name: 'Rafael', email: 'r@gmail.com' });
    const id = '0190f0f0-0000-7000-8000-000000000002';
    expect(createManualRegistrationSchema.parse({ ...base, pilot: { existingPilotId: id } }).pilot).toEqual({ existingPilotId: id });
  });
});

describe('WhatsApp do piloto', () => {
  it('normaliza o que o piloto digita para 55 + DDD + número', () => {
    expect(normalizeWhatsapp('(83) 99999-0000')).toBe('5583999990000');
    expect(normalizeWhatsapp('+55 83 99999-0000')).toBe('5583999990000');
    expect(normalizeWhatsapp('83 3333-4444')).toBe('558333334444');
    expect(normalizeWhatsapp('5583999990000')).toBe('5583999990000');
  });

  it('recusa número sem DDD, curto, longo ou com DDD 0x', () => {
    for (const raw of ['', '99999-0000', '8399999', '(03) 99999-0000', '55839999900001']) {
      expect(normalizeWhatsapp(raw)).toBeNull();
    }
  });

  it('formata para a equipe ler', () => {
    expect(formatWhatsapp('5583999990000')).toBe('(83) 99999-0000');
    expect(formatWhatsapp('558333334444')).toBe('(83) 3333-4444');
  });

  const publicBase = { eventCategoryId: base.eventCategoryId, raceNumber: '27', bike: 'Honda CRF 250F', acceptWaiver: true };

  it('inscrição pública: WhatsApp obrigatório e gravado normalizado', () => {
    expect(createRegistrationSchema.parse({ ...publicBase, whatsapp: '(83) 99999-0000' }).whatsapp).toBe('5583999990000');
    for (const whatsapp of [undefined, '', '1234']) {
      const r = createRegistrationSchema.safeParse({ ...publicBase, whatsapp });
      expect(r.success ? [] : r.error.issues.map((i) => [i.path.join('.'), i.message])).toEqual([
        ['whatsapp', 'Informe o WhatsApp com DDD, ex.: (83) 99999-0000.'],
      ]);
    }
  });

  it('inscrição manual: WhatsApp opcional (vazio = sem número), mas validado se vier', () => {
    const pilot = { name: 'Rafael Menezes' };
    expect(createManualRegistrationSchema.parse({ ...base, pilot }).whatsapp).toBeNull();
    expect(createManualRegistrationSchema.parse({ ...base, pilot, whatsapp: '  ' }).whatsapp).toBeNull();
    expect(createManualRegistrationSchema.parse({ ...base, pilot, whatsapp: '83 99999-0000' }).whatsapp).toBe('5583999990000');
    expect(createManualRegistrationSchema.safeParse({ ...base, pilot, whatsapp: '123' }).success).toBe(false);
  });
});
