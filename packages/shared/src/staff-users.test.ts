import { describe, expect, it } from 'vitest';
import { pilotAccountSchema } from './registrations.js';
import { ROLE_LABELS } from './roles.js';
import {
  STAFF_ROLES,
  createStaffUserSchema,
  setPasswordSchema,
  updateStaffUserSchema,
} from './staff-users.js';

describe('createStaffUserSchema', () => {
  it('normaliza o e-mail (minúsculas, sem espaços) e apara o nome', () => {
    expect(createStaffUserSchema.parse({ name: '  Ana Lima ', email: ' Ana@MXPRO.test ', role: 'SECRETARY' })).toEqual({
      name: 'Ana Lima',
      email: 'ana@mxpro.test',
      role: 'SECRETARY',
    });
  });

  it('recusa perfil de piloto e e-mail inválido, com mensagens em português', () => {
    const r = createStaffUserSchema.safeParse({ name: 'Ana', email: 'nao-e-email', role: 'PILOT' });
    expect(r.success).toBe(false);
    const messages = r.error!.issues.map((i) => i.message);
    expect(messages).toContain('Informe um e-mail válido.');
    expect(messages).toContain('Escolha o perfil.');
  });
});

describe('updateStaffUserSchema', () => {
  it('aceita só o perfil ou só o nome; vazio é recusado', () => {
    expect(updateStaffUserSchema.parse({ role: 'TIMEKEEPER' })).toEqual({ role: 'TIMEKEEPER' });
    expect(updateStaffUserSchema.parse({ name: 'Bia' })).toEqual({ name: 'Bia' });
    expect(updateStaffUserSchema.safeParse({}).success).toBe(false);
  });
});

describe('setPasswordSchema', () => {
  it('mesma regra e mesmas mensagens da senha do piloto (8 a 200)', () => {
    for (const password of ['curta', 'x'.repeat(201)]) {
      const staff = setPasswordSchema.safeParse({ password });
      const pilot = pilotAccountSchema.shape.password.safeParse(password);
      expect(staff.success).toBe(false);
      expect(staff.error!.issues[0]!.message).toBe(pilot.error!.issues[0]!.message);
    }
    expect(setPasswordSchema.safeParse({ password: 'senha-boa' }).success).toBe(true);
  });
});

it('STAFF_ROLES tem rótulos em português', () => {
  expect(STAFF_ROLES.map((r) => ROLE_LABELS[r])).toEqual(['Organizador', 'Secretaria', 'Cronometrista']);
});
