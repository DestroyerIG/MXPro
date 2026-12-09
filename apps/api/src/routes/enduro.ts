import { SETTINGS_ID } from '@mxpro/db';
import { DEFAULT_BRANDING } from '@mxpro/shared';
import type { FastifyInstance } from 'fastify';
import { buildEnduroGridPdfDoc, enduroGridFileName } from '../enduro/enduro-grid-pdf.ts';
import { appendToEnduroStartGrid, enduroStartGridForPdf, generateEnduroStartGrid, getEnduroStartGrid } from '../enduro/enduro-grid.service.ts';
import { CONTENT_TYPE, brandLogo } from '../results/official-files.ts';
import { renderPdf } from '../results/official-pdf.ts';
import { enduroGrid, saveEnduroTimes } from '../enduro/enduro-times.service.ts';
import { AppError } from '../errors.ts';
import { idParam } from './params.ts';

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

/** Grade de tempos do Enduro (spec §6): só ORGANIZER e SECRETARY, a regra fica no service. */
export async function enduroRoutes(app: FastifyInstance): Promise<void> {
  const staff = app.requireRole('ORGANIZER', 'SECRETARY');
  const params = (raw: unknown) => {
    const day = (raw as { day?: unknown } | null)?.day;
    if (typeof day !== 'string' || !DAY_RE.test(day)) throw new AppError(404, 'ENDURO_DAY_NOT_FOUND', 'Este dia não faz parte do evento.');
    return {
      eventId: idParam(raw, 'EVENT_NOT_FOUND', 'Evento não encontrado.'),
      eventCategoryId: idParam(raw, 'CATEGORY_NOT_FOUND', 'Categoria não encontrada.', 'eventCategoryId'),
      day,
    };
  };

  /**
   * Tempos ou largadas do dia mudaram: o telão e a página pública buscam a classificação provisória de novo.
   * Depois do commit (o service já devolveu); falhar aqui só atrasa o ao vivo, nunca a gravação.
   */
  const notifyLive = async (p: { eventId: string; eventCategoryId: string; day: string }) => {
    try {
      const ec = await app.db.eventCategory.findUnique({ where: { id: p.eventCategoryId }, select: { categoryId: true } });
      if (ec) app.live.publishDayChanged(p.eventId, ec.categoryId, p.day);
    } catch (err) {
      app.log.error({ err }, 'ao vivo: falha ao avisar a mudança do Enduro');
    }
  };

  app.get('/events/:id/enduro/:eventCategoryId/:day', { preHandler: staff }, async (request) => {
    const p = params(request.params);
    return enduroGrid(app.db, p.eventId, p.eventCategoryId, p.day);
  });

  app.post('/events/:id/enduro/:eventCategoryId/:day/times', { preHandler: staff }, async (request) => {
    const p = params(request.params);
    const dto = await saveEnduroTimes(app.db, p.eventId, p.eventCategoryId, p.day, request.body, request.user!.id);
    await notifyLive(p);
    return dto;
  });

  // Grid de largada (horário de cada piloto): ver, gerar e imprimir. Organizador e secretaria.
  app.get('/events/:id/enduro/:eventCategoryId/:day/grid', { preHandler: staff }, async (request) => {
    const p = params(request.params);
    return getEnduroStartGrid(app.db, p.eventId, p.eventCategoryId, p.day);
  });

  app.post('/events/:id/enduro/:eventCategoryId/:day/grid', { preHandler: staff }, async (request) => {
    const p = params(request.params);
    const dto = await generateEnduroStartGrid(app.db, p.eventId, p.eventCategoryId, p.day, request.body, request.user!, app.now());
    await notifyLive(p);
    return dto;
  });

  // Piloto atrasado: entra na última posição, mesmo com passagem de CH lançada. Organizador e secretaria.
  app.post('/events/:id/enduro/:eventCategoryId/:day/grid/append', { preHandler: staff }, async (request) => {
    const p = params(request.params);
    const dto = await appendToEnduroStartGrid(app.db, p.eventId, p.eventCategoryId, p.day, request.body, request.user!, app.now());
    await notifyLive(p);
    return dto;
  });

  app.get('/events/:id/enduro/:eventCategoryId/:day/grid.pdf', { preHandler: staff }, async (request, reply) => {
    const p = params(request.params);
    const dto = await enduroStartGridForPdf(app.db, p.eventId, p.eventCategoryId, p.day);
    const settings = await app.db.settings.findUnique({ where: { id: SETTINGS_ID } });
    const brand = settings ?? DEFAULT_BRANDING;
    const logo = await brandLogo(brand.logoUrl, settings?.updatedAt.getTime() ?? 0, undefined);
    const branding = { brandName: brand.brandName, primaryColor: brand.primaryColor, logo, nameMode: brand.publicNameDisplay };
    let body: Buffer;
    try {
      body = await renderPdf(buildEnduroGridPdfDoc(dto, branding));
    } catch (err) {
      // Logo que não pode ser desenhado não derruba o arquivo: sai com o nome da marca.
      if (!logo) throw err;
      request.log.warn({ err }, 'logo inválido no PDF do grid; usando o nome da marca');
      body = await renderPdf(buildEnduroGridPdfDoc(dto, { ...branding, logo: null }));
    }
    return reply
      .header('content-type', CONTENT_TYPE.pdf)
      .header('content-disposition', `attachment; filename="${enduroGridFileName(dto)}"`)
      .header('cache-control', 'private, no-store')
      .send(body);
  });
}
