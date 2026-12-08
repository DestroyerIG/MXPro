import type { Role } from './roles.js';

/**
 * Constantes da equipe SEM depender do Zod: o front importa daqui sem levar a biblioteca de
 * validação para o bundle (mesma ideia de `roles.ts` e `registrations-defaults.ts`).
 */

/** Perfis da equipe da organização (piloto fica de fora: tem a própria área). */
export const STAFF_ROLES = ['ORGANIZER', 'SECRETARY', 'TIMEKEEPER'] as const satisfies readonly Role[];
export type StaffRole = (typeof STAFF_ROLES)[number];

/** Validade do link de acesso (criar/trocar a senha). */
export const ACCESS_LINK_TTL_HOURS = 48;

/** Regra da senha nova (equipe e piloto usam a mesma). */
export const PASSWORD_MIN_LENGTH = 8;
export const PASSWORD_MAX_LENGTH = 200;
