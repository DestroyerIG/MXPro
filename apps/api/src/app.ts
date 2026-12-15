import cors from '@fastify/cors';
import helmet from '@fastify/helmet';
import rateLimit from '@fastify/rate-limit';
import type { PrismaClient } from '@mxpro/db';
import Fastify, { type FastifyInstance } from 'fastify';
import type { AppConfig } from './config.ts';
import { registerAuth } from './auth/auth.plugin.ts';
import { registerErrorHandling } from './errors.ts';
import { type LiveHub, type LiveHubOptions, createLiveHub } from './live/live-bus.ts';
import { type MusicStorage, createSupabaseMusicStorage } from './music/music-storage.ts';
import { type MercadoPagoOAuth, createMercadoPagoOAuth } from './payments/mercadopago/oauth-client.ts';
import { type MercadoPagoOrders, createMercadoPagoOrders } from './payments/mercadopago/orders-client.ts';
import { categoryRoutes } from './routes/categories.ts';
import { championshipStandingsRoutes } from './routes/championship-standings.ts';
import { championshipRoutes } from './routes/championships.ts';
import { enduroRoutes } from './routes/enduro.ts';
import { eventRoutes } from './routes/events.ts';
import { accessRoutes, maskAccessToken } from './routes/access.ts';
import { authRoutes } from './routes/auth.ts';
import { healthRoutes } from './routes/health.ts';
import { liveRoutes } from './routes/live.ts';
import { musicRoutes } from './routes/music.ts';
import { paymentRoutes } from './routes/payments.ts';
import { pilotRoutes } from './routes/pilot.ts';
import { registrationRoutes } from './routes/registrations.ts';
import { resultsRoutes } from './routes/results.ts';
import { screenRoutes } from './routes/screens.ts';
import { settingsRoutes } from './routes/settings.ts';
import { timekeepingRoutes } from './routes/timekeeping.ts';
import { userRoutes } from './routes/users.ts';

declare module 'fastify' {
  interface FastifyInstance {
    /** Cliente do banco, disponível em todas as rotas como `app.db`. */
    db: PrismaClient;
    /** Hora atual (injetável nos testes). */
    now: () => Date;
    /** Integração com o Mercado Pago (null = não configurada). */
    mercadoPago: { config: AppConfig['mercadoPago']; oauth: MercadoPagoOAuth | null; orders: MercadoPagoOrders | null };
    /** Arquivos das músicas do telão (null = não configurado). */
    musicStorage: MusicStorage | null;
    /** Barramento do ao vivo: cache da classificação e streams SSE. */
    live: LiveHub;
  }
}

export interface AppDeps {
  config: AppConfig;
  /** Injetado (e não criado aqui) para os testes poderem usar um banco falso. */
  db: PrismaClient;
  /** Chamadas OAuth ao Mercado Pago. Os testes injetam uma versão falsa (sem rede). */
  mercadoPagoOAuth?: MercadoPagoOAuth;
  /** API de Orders (Pix). Os testes injetam uma versão simulada. */
  mercadoPagoOrders?: MercadoPagoOrders;
  /** Arquivos das músicas do telão. Os testes injetam uma versão em memória. */
  musicStorage?: MusicStorage;
  /** Relógio (os testes fixam a hora). */
  now?: () => Date;
  /** Ajustes do ao vivo (os testes encurtam coalescência e ping). */
  liveOptions?: LiveHubOptions;
}

/**
 * Monta a aplicação SEM abrir porta: o server.ts chama listen(); os testes usam app.inject().
 * Rotas finas: validam entrada e chamam services (docs/arquitetura.md §6).
 */
export async function buildApp({ config, db, mercadoPagoOAuth, mercadoPagoOrders, musicStorage, now, liveOptions }: AppDeps): Promise<FastifyInstance> {
  const app = Fastify({
    logger:
      config.nodeEnv === 'test'
        ? false
        : {
            level: config.logLevel,
            // Nunca registrar cookie/senha/token nos logs.
            redact: ['req.headers.cookie', 'req.headers.authorization', 'res.headers["set-cookie"]'],
            // O link de acesso leva o token na URL: o log da requisição mostra a URL sem ele.
            serializers: {
              req: (req) => ({
                method: req.method,
                url: maskAccessToken(req.url ?? ''),
                host: req.headers.host,
                remoteAddress: (req as { ip?: string }).ip,
              }),
            },
            ...(config.nodeEnv === 'development' ? { transport: { target: 'pino-pretty' } } : {}),
          },
    // Atrás de proxy reverso (HTTPS) o IP real vem do cabeçalho; necessário para limitar tentativas por IP.
    trustProxy: config.trustProxy,
  });

  app.decorate('db', db);
  app.decorate('mercadoPago', {
    config: config.mercadoPago,
    oauth: config.mercadoPago ? (mercadoPagoOAuth ?? createMercadoPagoOAuth(config.mercadoPago)) : null,
    orders: config.mercadoPago ? (mercadoPagoOrders ?? createMercadoPagoOrders()) : null,
  });
  app.decorate(
    'musicStorage',
    musicStorage ??
      (config.musicStorage
        ? createSupabaseMusicStorage(config.musicStorage, fetch, (failure) => app.log.warn(failure, 'armazenamento de músicas falhou'))
        : null),
  );
  app.decorate('now', now ?? (() => new Date()));
  app.decorate('live', createLiveHub({ db, now: () => app.now(), log: app.log, ...liveOptions }));
  // preClose (e não onClose): o Fastify só termina de fechar quando as conexões acabam, e um stream SSE
  // nunca acaba sozinho. Encerramos os streams antes de o servidor parar de aceitar conexões.
  app.addHook('preClose', (done) => {
    app.live.close();
    done();
  });
  registerErrorHandling(app);

  await app.register(helmet);
  await app.register(cors, {
    origin: config.corsOrigins,
    credentials: true, // o login usa cookie httpOnly
    // O painel lê o nome do PDF/planilha oficial no `content-disposition`; com front e API em domínios
    // diferentes, o navegador só mostra esse header ao JS se ele estiver listado aqui.
    exposedHeaders: ['content-disposition'],
  });
  // Limite de requisições: desligado por padrão, ligado rota a rota (ex.: login).
  await app.register(rateLimit, {
    global: false,
    errorResponseBuilder: () => ({ statusCode: 429, code: 'RATE_LIMITED', message: 'Muitas tentativas.' }),
  });
  await registerAuth(app, config);

  await app.register(
    async (api) => {
      await api.register(healthRoutes);
      await api.register(authRoutes);
      await api.register(userRoutes);
      await api.register(accessRoutes);
      await api.register(settingsRoutes);
      await api.register(championshipRoutes);
      await api.register(championshipStandingsRoutes);
      await api.register(eventRoutes);
      await api.register(categoryRoutes);
      await api.register(paymentRoutes);
      await api.register(registrationRoutes);
      await api.register(pilotRoutes);
      await api.register(timekeepingRoutes);
      await api.register(liveRoutes, { publicRateLimitPerMin: config.publicRateLimitPerMin });
      await api.register(resultsRoutes);
      await api.register(enduroRoutes);
      await api.register(musicRoutes);
      await api.register(screenRoutes, { publicRateLimitPerMin: config.publicRateLimitPerMin });
    },
    { prefix: '/api' },
  );

  return app;
}
