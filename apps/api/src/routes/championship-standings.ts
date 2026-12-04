import { SETTINGS_ID } from '@mxpro/db';
import { DEFAULT_BRANDING } from '@mxpro/shared';
import type { FastifyInstance, FastifyReply } from 'fastify';
import { z } from 'zod';
import { buildStandingsPdfDoc, standingsFileName } from '../championship/standings-pdf.ts';
import { buildStandingsXlsx } from '../championship/standings-xlsx.ts';
import { championshipStandings, standingsCategoryNotFound } from '../championship/standings.service.ts';
import { CONTENT_TYPE, brandLogo } from '../results/official-files.ts';
import { renderPdf } from '../results/official-pdf.ts';
import { idParam } from './params.ts';

const championshipId = (params: unknown) => idParam(params, 'CHAMPIONSHIP_NOT_FOUND', 'Campeonato não encontrado.');

/** `?categoryId=` opcional; id malformado é uma categoria que não existe no campeonato (404). */
function categoryQuery(query: unknown): string | undefined {
  const parsed = z.object({ categoryId: z.uuid().optional() }).safeParse(query ?? {});
  if (!parsed.success) throw standingsCategoryNotFound();
  return parsed.data.categoryId;
}

/** Ranking do campeonato para a equipe (fase 7, spec §7.2): nome completo e `pilotId`. */
export async function championshipStandingsRoutes(app: FastifyInstance): Promise<void> {
  const staff = app.requireRole('ORGANIZER', 'SECRETARY');

  app.get('/championships/:id/standings', { preHandler: staff }, async (request) => {
    const categoryId = categoryQuery(request.query);
    return championshipStandings(app.db, championshipId(request.params), {
      nameMode: 'FULL',
      now: app.now(),
      ...(categoryId ? { categoryId } : {}),
    });
  });

  // Arquivos: nome público (LGPD) e calculados na hora, então sem cache e sem guardar no navegador.
  app.get('/championships/:id/standings.pdf', { preHandler: staff }, async (request, reply) => {
    const categoryId = categoryQuery(request.query);
    const dto = await championshipStandings(app.db, championshipId(request.params), {
      nameMode: 'PUBLIC',
      now: app.now(),
      ...(categoryId ? { categoryId } : {}),
    });
    const settings = await app.db.settings.findUnique({ where: { id: SETTINGS_ID } });
    const brand = settings ?? DEFAULT_BRANDING;
    const logo = await brandLogo(brand.logoUrl, settings?.updatedAt.getTime() ?? 0, undefined);
    const branding = { brandName: brand.brandName, primaryColor: brand.primaryColor, logo, nameMode: brand.publicNameDisplay };
    let body: Buffer;
    try {
      body = await renderPdf(buildStandingsPdfDoc(dto, branding));
    } catch (err) {
      // Logo que não pode ser desenhado (imagem corrompida, SVG inválido) não derruba o arquivo: sai com o nome da marca.
      if (!logo) throw err;
      request.log.warn({ err }, 'logo inválido no PDF do ranking; usando o nome da marca');
      body = await renderPdf(buildStandingsPdfDoc(dto, { ...branding, logo: null }));
    }
    return sendFile(reply, standingsFileName(dto, 'pdf'), CONTENT_TYPE.pdf, body);
  });

  app.get('/championships/:id/standings.xlsx', { preHandler: staff }, async (request, reply) => {
    const dto = await championshipStandings(app.db, championshipId(request.params), { nameMode: 'PUBLIC', now: app.now() });
    return sendFile(reply, standingsFileName(dto, 'xlsx'), CONTENT_TYPE.xlsx, await buildStandingsXlsx(dto));
  });
}

function sendFile(reply: FastifyReply, fileName: string, contentType: string, body: Buffer) {
  return reply
    .header('content-type', contentType)
    .header('content-disposition', `attachment; filename="${fileName}"`)
    .header('cache-control', 'private, no-store')
    .send(body);
}
