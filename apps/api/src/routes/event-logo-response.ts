import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { readEventLogo } from '../events/event-logo.service.ts';

/** Envia a logo com tipo guardado, `nosniff` e ETag (sha256); responde 304 se o navegador já tem a mesma. */
export async function sendEventLogo(
  app: FastifyInstance,
  request: FastifyRequest,
  reply: FastifyReply,
  id: string,
  opts: { publicOnly: boolean },
) {
  const logo = await readEventLogo(app.db, id, opts);
  const etag = `"${logo.sha256}"`;
  reply
    .header('x-content-type-options', 'nosniff')
    .header('etag', etag)
    // A URL leva `?v=<logoVersion>`: trocar a logo troca a URL, então o cache longo é seguro.
    .header('cache-control', opts.publicOnly ? 'public, max-age=31536000, immutable' : 'private, max-age=31536000, immutable');
  if (request.headers['if-none-match'] === etag) return reply.status(304).send();
  return reply.type(logo.contentType).send(logo.data);
}
