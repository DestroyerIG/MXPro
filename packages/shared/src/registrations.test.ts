import { describe, expect, it } from 'vitest';
import { createManualRegistrationSchema } from './registrations.js';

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
