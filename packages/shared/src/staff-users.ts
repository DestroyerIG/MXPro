import { z } from 'zod';
import { newPasswordSchema } from './auth.js';
import { STAFF_ROLES, type StaffRole } from './staff-users-defaults.js';

export * from './staff-users-defaults.js';

/**
 * Equipe da organização (organizador, secretaria, cronometrista) e o link de acesso de uso único
 * com que cada pessoa cria a própria senha. O organizador nunca vê nem define senha.
 */

const staffNameSchema = z
  .string('Informe o nome.')
  .trim()
  .min(2, 'Informe o nome.')
  .max(120, 'Use no máximo 120 caracteres.');

const staffRoleSchema = z.enum(STAFF_ROLES, 'Escolha o perfil.');

/** POST /api/users */
export const createStaffUserSchema = z.object({
  name: staffNameSchema,
  email: z
    .string('Informe o e-mail.')
    .trim()
    .toLowerCase()
    .pipe(z.email('Informe um e-mail válido.').max(254, 'E-mail longo demais.')),
  role: staffRoleSchema,
});
export type CreateStaffUserRequest = z.input<typeof createStaffUserSchema>;

/** PATCH /api/users/:id (ao menos um campo). */
export const updateStaffUserSchema = z
  .object({ name: staffNameSchema.optional(), role: staffRoleSchema.optional() })
  .refine((v) => v.name !== undefined || v.role !== undefined, 'Informe o nome ou o perfil.');
export type UpdateStaffUserRequest = z.input<typeof updateStaffUserSchema>;

/** POST /api/access/:token */
export const setPasswordSchema = z.object({ password: newPasswordSchema });
export type SetPasswordRequest = z.input<typeof setPasswordSchema>;

/** Pessoa da equipe na listagem (nunca o hash da senha nem tokens). */
export interface StaffUserDto {
  id: string;
  name: string;
  email: string;
  role: StaffRole;
  active: boolean;
  /** ISO 8601 (UTC). */
  createdAt: string;
  /** false = ainda não criou a senha ("Aguardando senha"). */
  hasPassword: boolean;
}

/** Resposta de GET /api/users. */
export interface StaffUsersResponse {
  users: StaffUserDto[];
}

/** Link recém-gerado: o token aparece só nesta resposta (no banco fica só o hash). */
export interface AccessLinkDto {
  accessToken: string;
  /** ISO 8601 (UTC). */
  expiresAt: string;
}

/** Resposta de POST /api/users. */
export interface CreateStaffUserResponse extends AccessLinkDto {
  user: StaffUserDto;
}

/** Resposta de GET /api/access/:token (página pública de criar senha). */
export interface AccessLinkInfoDto {
  name: string;
  email: string;
}
