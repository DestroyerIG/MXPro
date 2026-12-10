import { describe, expect, it } from 'vitest';
import { changePasswordSchema, updatePilotProfileSchema } from './profile.js';

const issues = (r: { success: boolean; error?: { issues: { path: PropertyKey[]; message: string }[] } }) =>
  r.success ? [] : r.error!.issues.map((i) => [i.path.join('.'), i.message]);

describe('perfil do piloto', () => {
  it('nome completo e WhatsApp normalizado', () => {
    expect(updatePilotProfileSchema.parse({ name: ' Rafael Menezes ', whatsapp: '(83) 99999-0000' })).toEqual({
      name: 'Rafael Menezes',
      whatsapp: '5583999990000',
    });
  });

  it('WhatsApp vazio ou inválido e nome sem sobrenome: erro no campo', () => {
    expect(issues(updatePilotProfileSchema.safeParse({ name: 'Rafael', whatsapp: '' }))).toEqual([
      ['name', 'Informe o nome completo (nome e sobrenome).'],
      ['whatsapp', 'Informe o WhatsApp com DDD, ex.: (83) 99999-0000.'],
    ]);
  });
});

describe('troca de senha', () => {
  it('pede a atual e uma nova com 8+ caracteres, diferente da atual', () => {
    expect(issues(changePasswordSchema.safeParse({ currentPassword: '', newPassword: '123' }))).toEqual([
      ['currentPassword', 'Informe a senha atual.'],
      ['newPassword', 'Use pelo menos 8 caracteres na senha.'],
    ]);
    expect(issues(changePasswordSchema.safeParse({ currentPassword: 'senha-forte-1', newPassword: 'senha-forte-1' }))).toEqual([
      ['newPassword', 'A senha nova precisa ser diferente da atual.'],
    ]);
    expect(changePasswordSchema.safeParse({ currentPassword: 'senha-forte-1', newPassword: 'outra-senha-2' }).success).toBe(true);
  });
});
