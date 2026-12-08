import type { AccessLinkInfoDto } from '@mxpro/shared';
import type { FastifyInstance } from 'fastify';
import { getAccessLinkInfo, setPasswordWithAccessLink } from '../auth/access-links.service.ts';

/** Limite por IP: o token tem 256 bits (adivinhar é inviável), mas cada POST válido gasta um argon2. */
const rateLimit = { config: { rateLimit: { max: 10, timeWindow: '1 minute' } } };

const tokenOf = (params: unknown) => String((params as { token?: unknown }).token ?? '');

/**
 * Link de acesso (público, sem login): a pessoa da equipe vê o próprio nome e cria a senha.
 * O token vai na URL: o logger da API mascara `/api/access/<token>` (ver `app.ts`).
 */
export async function accessRoutes(app: FastifyInstance): Promise<void> {
  app.get('/access/:token', rateLimit, async (request, reply) => {
    reply.header('cache-control', 'no-store');
    return (await getAccessLinkInfo(app.db, tokenOf(request.params), app.now())) satisfies AccessLinkInfoDto;
  });

  app.post('/access/:token', rateLimit, async (request, reply) => {
    await setPasswordWithAccessLink(app.db, tokenOf(request.params), request.body, app.now());
    return reply.status(204).send();
  });
}

/** Tira o token de `/api/access/<token>` antes de qualquer log (o resto da URL fica igual). */
export function maskAccessToken(url: string): string {
  return url.replace(/(\/access\/)[^/?#]+/, '$1***');
}
