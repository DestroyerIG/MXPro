import type { FastifyInstance } from 'fastify';
import {
  createRegistration,
  getPublicEvent,
  getRegistration,
  listMyRegistrations,
  renewPix,
} from '../registrations/registrations.service.ts';
import { changeCategory, createDifferencePix, receiveDifference, refundDifference } from '../registrations/category-change.service.ts';
import { confirmPaymentManually } from '../registrations/manual-payment.service.ts';
import { createManualRegistration, searchPilots } from '../registrations/manual-registration.service.ts';
import { changeRaceNumber, listEventRegistrations, setInspection } from '../registrations/staff-registrations.service.ts';
import { sendEventLogo } from './event-logo-response.ts';
import { idParam } from './params.ts';
import { pixDeps } from './payments.ts';

const eventId = (p: unknown) => idParam(p, 'EVENT_NOT_FOUND', 'Evento não encontrado ou ainda não publicado.');
const registrationId = (p: unknown) => idParam(p, 'REGISTRATION_NOT_FOUND', 'Inscrição não encontrada.');
const staffRegistrationId = (p: unknown) =>
  idParam(p, 'REGISTRATION_NOT_FOUND', 'Inscrição não encontrada neste evento.', 'registrationId');

/**
 * Inscrições (ADR 0004).
 * - Públicas (sem login): a página do evento e a inscrição, que cria a conta do piloto na primeira vez.
 * - Do piloto: acompanhar a inscrição (tela "Aguardando pagamento"), gerar o Pix de novo e listar as suas.
 */
export async function registrationRoutes(app: FastifyInstance): Promise<void> {
  app.get('/public/events/:id', async (request, reply) => {
    // Cache curto: muitos celulares abrindo o link do evento ao mesmo tempo. Vagas são revalidadas na inscrição.
    reply.header('cache-control', 'public, max-age=15');
    return getPublicEvent(app.db, eventId(request.params), app.now());
  });

  // Logo do evento publicado (sem login). Rascunho/encerrado/cancelado: 404.
  app.get('/public/events/:id/logo', async (request, reply) =>
    sendEventLogo(app, request, reply, eventId(request.params), { publicOnly: true }),
  );

  app.post(
    '/public/events/:id/registrations',
    // Limite por IP: cria conta e reserva vaga (evita robô ocupando todas as vagas).
    { config: { rateLimit: { max: 10, timeWindow: '1 minute' } } },
    async (request, reply) => {
      // Login é opcional aqui: quem já tem conta entra antes; quem não tem cria na própria inscrição.
      const token = request.cookies[app.sessionCookie];
      const session = token ? await app.auth.resolve(token) : null;
      const meta = { ip: request.ip, userAgent: request.headers['user-agent'] };
      const { response, session: created } = await createRegistration(
        { db: app.db, auth: app.auth, pix: pixDeps(app) },
        eventId(request.params),
        request.body ?? {},
        { user: session?.user ?? null, meta, now: app.now() },
      );
      if (created) app.setSessionCookie(reply, created.token, created.expiresAt);
      request.log.info(
        { registrationId: response.registration.id, userId: session?.user.id ?? created?.user.id, newAccount: Boolean(created) },
        'inscrição criada',
      );
      return reply.status(201).send(response);
    },
  );

  app.get('/registrations/:id', { preHandler: app.authenticate }, async (request) =>
    getRegistration(pixDeps(app), registrationId(request.params), request.user!, app.now()),
  );

  app.post('/registrations/:id/pix', { preHandler: app.requireRole('PILOT') }, async (request) =>
    renewPix(pixDeps(app), registrationId(request.params), request.user!, app.now()),
  );

  // ─── Equipe: lista de inscritos, vistoria e troca de número (secretaria e organizador) ───
  const staff = app.requireRole('ORGANIZER', 'SECRETARY');
  app.get('/events/:id/registrations', { preHandler: staff }, async (request) => ({
    registrations: await listEventRegistrations(app.db, eventId(request.params), app.now()),
  }));
  // Inscrição manual (sem Pix) e busca de pilotos já cadastrados (para não duplicar o cadastro).
  app.post('/events/:id/registrations/manual', { preHandler: staff }, async (request, reply) => {
    const row = await createManualRegistration(app.db, eventId(request.params), request.body ?? {}, request.user!.id, app.now());
    request.log.info({ userId: request.user!.id, registrationId: row.id }, 'inscrição manual criada');
    return reply.status(201).send(row);
  });
  app.get('/pilots', { preHandler: staff }, async (request) => ({
    pilots: await searchPilots(app.db, (request.query as { search?: unknown } | undefined)?.search),
  }));
  app.patch('/events/:id/registrations/:registrationId/inspection', { preHandler: staff }, async (request) => {
    const row = await setInspection(app.db, eventId(request.params), staffRegistrationId(request.params), request.body ?? {}, request.user!, app.now());
    request.log.info({ userId: request.user!.id, registrationId: row.id, inspection: row.inspectionStatus }, 'vistoria registrada');
    return row;
  });
  app.patch('/events/:id/registrations/:registrationId/race-number', { preHandler: staff }, async (request) => {
    const row = await changeRaceNumber(app.db, eventId(request.params), staffRegistrationId(request.params), request.body ?? {}, request.user!, app.now());
    request.log.info({ userId: request.user!.id, registrationId: row.id, raceNumber: row.raceNumber }, 'nº de largada trocado');
    return row;
  });
  // Baixa manual do pagamento (comprovante conferido, dinheiro, Pix direto): motivo obrigatório, auditada.
  app.post('/events/:id/registrations/:registrationId/confirm-payment', { preHandler: staff }, async (request) => {
    const row = await confirmPaymentManually(app.db, eventId(request.params), staffRegistrationId(request.params), request.body ?? {}, request.user!, app.now());
    request.log.info({ userId: request.user!.id, registrationId: row.id }, 'pagamento confirmado manualmente');
    return row;
  });

  // ─── Troca de categoria e a diferença de valor (organizador; a baixa da diferença recebida também é da secretaria) ───
  const organizer = app.requireRole('ORGANIZER');
  app.patch('/events/:id/registrations/:registrationId/category', { preHandler: organizer }, async (request) => {
    const row = await changeCategory(app.db, eventId(request.params), staffRegistrationId(request.params), request.body ?? {}, request.user!, app.now());
    request.log.info({ userId: request.user!.id, registrationId: row.id, eventCategoryId: row.category.id }, 'categoria da inscrição trocada');
    return row;
  });
  app.post('/events/:id/registrations/:registrationId/difference-pix', { preHandler: organizer }, async (request) => {
    const row = await createDifferencePix(pixDeps(app), eventId(request.params), staffRegistrationId(request.params), request.user!, app.now());
    request.log.info({ userId: request.user!.id, registrationId: row.id, paymentId: row.differencePix?.paymentId }, 'Pix da diferença gerado');
    return row;
  });
  app.post('/events/:id/registrations/:registrationId/difference-received', { preHandler: staff }, async (request) => {
    const row = await receiveDifference(app.db, eventId(request.params), staffRegistrationId(request.params), request.body ?? {}, request.user!, app.now());
    request.log.info({ userId: request.user!.id, registrationId: row.id }, 'diferença recebida (baixa manual)');
    return row;
  });
  app.post('/events/:id/registrations/:registrationId/difference-refunded', { preHandler: organizer }, async (request) => {
    const row = await refundDifference(app.db, eventId(request.params), staffRegistrationId(request.params), request.body ?? {}, request.user!, app.now());
    request.log.info({ userId: request.user!.id, registrationId: row.id }, 'diferença devolvida');
    return row;
  });

  app.get('/me/registrations', { preHandler: app.requireRole('PILOT') }, async (request) => ({
    registrations: await listMyRegistrations(app.db, request.user!.id, app.now()),
  }));
}
