import type { FastifyInstance, FastifyRequest } from 'fastify';
import { AppError } from '../errors.ts';
import { getCategoryDayDetail, listCategoryDays } from '../results/category-day.service.ts';
import {
  type CorrectionContext,
  addPenalty,
  discardUnidentified,
  disqualify,
  linkUnidentified,
  undoEvent,
} from '../results/corrections.service.ts';
import { type OfficialFileFormat, officialFile } from '../results/official-files.ts';
import { officialize, reopen } from '../results/official.service.ts';
import { idParam } from './params.ts';

const eventId = (p: unknown) => idParam(p, 'EVENT_NOT_FOUND', 'Evento não encontrado.');
const heatId = (p: unknown) => idParam(p, 'HEAT_NOT_FOUND', 'Bateria não encontrada.', 'heatId');
const eventCategoryId = (p: unknown) => idParam(p, 'CATEGORY_NOT_FOUND', 'Categoria não encontrada.', 'eventCategoryId');
const officialResultId = (p: unknown) => idParam(p, 'OFFICIAL_NOT_FOUND', 'Resultado oficial não encontrado.', 'officialResultId');
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

/** Dia `AAAA-MM-DD` que existe no calendário (400 se não). */
function validDay(raw: unknown): string {
  const value = (raw as { day?: unknown } | null)?.day;
  if (typeof value === 'string' && DAY_RE.test(value)) {
    const d = new Date(`${value}T00:00:00Z`);
    if (!Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === value) return value;
  }
  throw new AppError(400, 'INVALID_DAY', 'Dia inválido. Use o formato AAAA-MM-DD.');
}

/**
 * Resultados do organizador (fase 6b, spec §5.1 a §5.3): categoria no dia, correções depois da bateria e
 * passagens "fora da lista". Tudo só para o ORGANIZER; a regra fica nos services.
 */
export async function resultsRoutes(app: FastifyInstance): Promise<void> {
  const organizer = app.requireRole('ORGANIZER');
  const staff = app.requireRole('ORGANIZER', 'SECRETARY');

  // A lista também é da secretaria (ela digita os tempos do enduro); detalhe, oficializar e reabrir seguem do organizador.
  app.get('/events/:id/results', { preHandler: staff }, async (request) => listCategoryDays(app.db, eventId(request.params), request.log));

  app.get('/events/:id/results/:eventCategoryId/:day', { preHandler: organizer }, async (request) =>
    getCategoryDayDetail(app.db, eventId(request.params), eventCategoryId(request.params), validDay(request.params), app.now(), request.log),
  );

  // Oficializar e reabrir (spec §5.4): o service publica `official` no ao vivo depois do commit.
  app.post('/events/:id/results/:eventCategoryId/:day/officialize', { preHandler: organizer }, async (request, reply) => {
    const dto = await officialize(app.db, eventId(request.params), eventCategoryId(request.params), validDay(request.params), request.user!.id, {
      now: app.now(),
      live: app.live,
      log: request.log,
    });
    return reply.status(201).send(dto);
  });

  app.post('/events/:id/official-results/:officialResultId/reopen', { preHandler: organizer }, async (request) =>
    reopen(app.db, eventId(request.params), officialResultId(request.params), request.user!.id, request.body, { now: app.now(), live: app.live, log: request.log }),
  );

  // PDF e planilha de qualquer revisão, inclusive as reabertas (com marca d'água no PDF), spec §5.6.
  for (const format of ['pdf', 'xlsx'] as const satisfies OfficialFileFormat[]) {
    app.get(`/events/:id/official-results/:officialResultId.${format}`, { preHandler: organizer }, async (request, reply) => {
      const file = await officialFile(app.db, eventId(request.params), officialResultId(request.params), format, { log: request.log });
      return reply
        .header('content-type', file.contentType)
        .header('content-disposition', `attachment; filename="${file.fileName}"`)
        .header('cache-control', 'private, no-store')
        .send(file.body);
    });
  }

  const actions: Record<string, (ctx: CorrectionContext, body: unknown) => Promise<string[]>> = {
    'corrections/penalty': addPenalty,
    'corrections/dsq': disqualify,
    'corrections/undo': undoEvent,
    'unidentified/link': linkUnidentified,
    'unidentified/discard': discardUnidentified,
  };

  for (const [path, action] of Object.entries(actions)) {
    app.post(`/events/:id/heats/:heatId/${path}`, { preHandler: organizer }, async (request: FastifyRequest, reply) => {
      const ctx: CorrectionContext = {
        db: app.db,
        eventId: eventId(request.params),
        heatId: heatId(request.params),
        userId: request.user!.id,
        clock: app.now,
        log: request.log,
      };
      try {
        const accepted = await action(ctx, request.body);
        return reply.status(201).send({ accepted });
      } finally {
        // Mesmo caminho da pista: o ao vivo (público e telão) recalcula a bateria. Fica no `finally` porque um
        // erro depois do commit não pode deixar o ao vivo velho; avisar sem mudança só custa um recálculo.
        app.live.notifyHeatChanged(ctx.heatId);
      }
    });
  }
}
