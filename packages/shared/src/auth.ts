import { z } from 'zod';
import { ROLES } from './roles.js';
import { PASSWORD_MAX_LENGTH, PASSWORD_MIN_LENGTH } from './staff-users-defaults.js';

/**
 * Contratos de autenticação usados pela API (validação) e pelo front (tipos).
 * Um só lugar: se a regra mudar, os dois lados mudam juntos.
 * O front importa daqui só TIPOS (`import type`), que somem no build: o Zod não vai para o bundle.
 */

export const loginRequestSchema = z.object({
  email: z
    .string('Informe o e-mail.')
    .trim()
    .toLowerCase()
    .pipe(z.email('Informe um e-mail válido.').max(254)),
  // Sem regra de complexidade aqui: o login só confere. Limite evita hash de textos gigantes (DoS).
  password: z.string('Informe a senha.').min(1, 'Informe a senha.').max(200, 'Senha longa demais.'),
});
export type LoginRequest = z.input<typeof loginRequestSchema>;

/** Senha nova (conta do piloto e link de acesso da equipe): mesma regra e mesmas mensagens. */
export const newPasswordSchema = z
  .string('Crie uma senha.')
  .min(PASSWORD_MIN_LENGTH, `Use pelo menos ${PASSWORD_MIN_LENGTH} caracteres na senha.`)
  .max(PASSWORD_MAX_LENGTH, 'Senha longa demais.');

export const sessionUserSchema = z.object({
  id: z.uuid(),
  name: z.string(),
  email: z.email(),
  role: z.enum(ROLES),
});
export type SessionUser = z.infer<typeof sessionUserSchema>;

/** Resposta de POST /api/auth/login e GET /api/auth/me. */
export const sessionResponseSchema = z.object({
  user: sessionUserSchema,
  /** ISO 8601 (UTC). */
  expiresAt: z.iso.datetime(),
});
export type SessionResponse = z.infer<typeof sessionResponseSchema>;
