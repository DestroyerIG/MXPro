import { z } from 'zod';
import { newPasswordSchema } from './auth.js';
import { pilotAccountSchema, whatsappSchema } from './registrations.js';

/**
 * "Meu perfil" do piloto: o que ele mesmo pode mudar (nome e WhatsApp) e a troca de senha.
 * O e-mail é o login e não muda por aqui.
 */
export interface PilotProfileDto {
  name: string;
  email: string | null;
  /** Só dígitos com DDI (ex.: 5583999990000); nulo se ainda não informou. */
  whatsapp: string | null;
}

/** PATCH /api/me/profile: nome completo e WhatsApp (o WhatsApp não pode ficar vazio). */
export const updatePilotProfileSchema = z.object({
  name: pilotAccountSchema.shape.name,
  whatsapp: whatsappSchema,
});
export type UpdatePilotProfileRequest = z.input<typeof updatePilotProfileSchema>;

/** POST /api/auth/password: a senha atual confirma que é a própria pessoa (sessão esquecida aberta, por exemplo). */
export const changePasswordSchema = z
  .object({
    currentPassword: z.string('Informe a senha atual.').min(1, 'Informe a senha atual.'),
    newPassword: newPasswordSchema,
  })
  .refine((v) => v.newPassword !== v.currentPassword, { path: ['newPassword'], message: 'A senha nova precisa ser diferente da atual.' });
export type ChangePasswordRequest = z.input<typeof changePasswordSchema>;
