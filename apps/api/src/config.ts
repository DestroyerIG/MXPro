import { z } from 'zod';
import type { MusicStorageConfig } from './music/music-storage.ts';
import './zod-pt.ts';

/**
 * Configuração da API, lida das variáveis de ambiente e VALIDADA na subida (Zod).
 * Variável faltando ou inválida = a API não sobe, com mensagem dizendo o que corrigir.
 * Segredos só por ambiente, nunca no código (docs/arquitetura.md §5.7).
 */
const DEV_ORIGIN = 'http://localhost:4200';

/** Variável criada e deixada em branco (comum no painel do servidor) vale como não preenchida. */
const blankAsMissing = (v: unknown) => (typeof v === 'string' && v.trim() === '' ? undefined : v);

const schema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    HOST: z.string().default('127.0.0.1'),
    PORT: z.coerce.number().int().min(1).max(65_535).default(3000),
    DATABASE_URL: z.string().startsWith('postgresql://', 'deve começar com postgresql://'),
    /** Origens do front autorizadas a chamar a API (CORS), separadas por vírgula. */
    CORS_ORIGINS: z
      .string()
      .optional()
      .transform((v) => (v ? v.split(',').map((o) => o.trim()).filter(Boolean) : undefined))
      .pipe(z.array(z.url('cada origem deve ser uma URL, ex.: https://meudominio.com.br')).optional()),
    LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace']).default('info'),
    /** Duração da sessão sem uso. Renova sozinha enquanto o usuário usa o sistema. */
    SESSION_TTL_HOURS: z.coerce.number().int().min(1).max(720).default(12),
    /** "true" = atrás de proxy reverso: o IP real (rate limit) vem do X-Forwarded-For. Padrão: só em produção. */
    TRUST_PROXY: z.enum(['true', 'false']).optional(),
    // ─── Mercado Pago (ADR 0005). Credenciais do APLICATIVO em "Suas integrações"; a conta que
    // recebe é a do contratante, conectada pela tela Financeiro (OAuth). Opcionais em desenvolvimento.
    MP_CLIENT_ID: z.string().trim().min(1).optional(),
    MP_CLIENT_SECRET: z.string().trim().min(1).optional(),
    /** URL de retorno cadastrada no aplicativo; precisa ser IGUAL à cadastrada (ex.: https://dominio/api/payments/mercadopago/callback). */
    MP_REDIRECT_URI: z.url('deve ser uma URL, ex.: https://meudominio.com.br/api/payments/mercadopago/callback').optional(),
    /** Assinatura secreta dos webhooks (Suas integrações > Webhooks): valida que o aviso veio do Mercado Pago. */
    MP_WEBHOOK_SECRET: z.string().trim().min(1).optional(),
    /** "true" = credenciais de teste (sandbox) na troca do código. */
    MP_TEST_MODE: z.enum(['true', 'false']).default('false'),
    /** Limite por IP das rotas públicas do ao vivo, por minuto (muita gente na pista sai pelo mesmo IP). */
    PUBLIC_RATE_LIMIT_PER_MIN: z.coerce.number().int().min(1).default(300),
    /** Chave de 32 bytes em base64 que criptografa os tokens no banco. Gere com: openssl rand -base64 32 */
    PAYMENT_TOKEN_KEY: z
      .string()
      .optional()
      .refine((v) => v === undefined || Buffer.from(v, 'base64').length === 32, 'deve ter 32 bytes em base64 (openssl rand -base64 32)'),
    // ─── Músicas do telão (ADR 0015): Supabase Storage. Sem as duas primeiras, o recurso fica desligado.
    SUPABASE_URL: z.preprocess(
      blankAsMissing,
      z.url('deve ser a URL do projeto, ex.: https://abc.supabase.co').transform((v) => v.replace(/\/+$/, '')).optional(),
    ),
    SUPABASE_SECRET_KEY: z.preprocess(blankAsMissing, z.string().trim().optional()),
    MUSIC_BUCKET: z.preprocess(blankAsMissing, z.string().regex(/^[a-z0-9-]+$/, 'use só letras minúsculas, números e hífen').default('telao-musicas')),
  })
  .superRefine((env, ctx) => {
    if (env.NODE_ENV === 'production' && !env.CORS_ORIGINS?.length) {
      ctx.addIssue({ code: 'custom', path: ['CORS_ORIGINS'], message: 'obrigatório em produção' });
    }
    // Mercado Pago: tudo ou nada (metade configurada é erro de digitação, não "desligado").
    const mp = ['MP_CLIENT_ID', 'MP_CLIENT_SECRET', 'MP_REDIRECT_URI', 'MP_WEBHOOK_SECRET', 'PAYMENT_TOKEN_KEY'] as const;
    const set = mp.filter((k) => env[k] !== undefined);
    if (set.length > 0 && set.length < mp.length) {
      for (const k of mp.filter((k) => env[k] === undefined)) {
        ctx.addIssue({ code: 'custom', path: [k], message: 'obrigatório junto com as demais variáveis do Mercado Pago' });
      }
    }
    if ((env.SUPABASE_URL === undefined) !== (env.SUPABASE_SECRET_KEY === undefined)) {
      const missing = env.SUPABASE_URL === undefined ? 'SUPABASE_URL' : 'SUPABASE_SECRET_KEY';
      ctx.addIssue({ code: 'custom', path: [missing], message: 'obrigatório junto com a outra variável do Supabase' });
    }
  });

/** Integração com o Mercado Pago; null = não configurada (a tela Financeiro explica o que falta). */
export interface MercadoPagoConfig {
  clientId: string;
  clientSecret: string;
  redirectUri: string;
  /** Segredo que assina os webhooks (HMAC-SHA256). */
  webhookSecret: string;
  testMode: boolean;
  /** Chave AES-256 dos tokens guardados no banco. */
  tokenKey: Buffer;
}

export interface AppConfig {
  nodeEnv: 'development' | 'test' | 'production';
  host: string;
  port: number;
  databaseUrl: string;
  corsOrigins: string[];
  logLevel: 'fatal' | 'error' | 'warn' | 'info' | 'debug' | 'trace';
  sessionTtlMs: number;
  /** Cookie só por HTTPS (produção). Em desenvolvimento o front roda em http://localhost. */
  cookieSecure: boolean;
  /** Confiar no X-Forwarded-For (IP real atrás do proxy reverso). */
  trustProxy: boolean;
  /** Requisições por minuto, por IP, nas rotas públicas `/api/public/live/*`. */
  publicRateLimitPerMin: number;
  mercadoPago: MercadoPagoConfig | null;
  /** Armazenamento das músicas do telão; null = não configurado. */
  musicStorage: MusicStorageConfig | null;
}

export function loadConfig(env: Record<string, string | undefined>): AppConfig {
  const result = schema.safeParse(env);
  if (!result.success) {
    const problems = result.error.issues.map((i) => `  - ${i.path.join('.')}: ${i.message}`).join('\n');
    throw new Error(`Configuração inválida da API:\n${problems}\nVeja o .env.example.`);
  }
  const e = result.data;
  return {
    nodeEnv: e.NODE_ENV,
    host: e.HOST,
    port: e.PORT,
    databaseUrl: e.DATABASE_URL,
    corsOrigins: e.CORS_ORIGINS ?? [DEV_ORIGIN],
    logLevel: e.LOG_LEVEL,
    sessionTtlMs: e.SESSION_TTL_HOURS * 3_600_000,
    cookieSecure: e.NODE_ENV === 'production',
    trustProxy: e.TRUST_PROXY ? e.TRUST_PROXY === 'true' : e.NODE_ENV === 'production',
    publicRateLimitPerMin: e.PUBLIC_RATE_LIMIT_PER_MIN,
    mercadoPago:
      e.MP_CLIENT_ID && e.MP_CLIENT_SECRET && e.MP_REDIRECT_URI && e.MP_WEBHOOK_SECRET && e.PAYMENT_TOKEN_KEY
        ? {
            clientId: e.MP_CLIENT_ID,
            clientSecret: e.MP_CLIENT_SECRET,
            redirectUri: e.MP_REDIRECT_URI,
            webhookSecret: e.MP_WEBHOOK_SECRET,
            testMode: e.MP_TEST_MODE === 'true',
            tokenKey: Buffer.from(e.PAYMENT_TOKEN_KEY, 'base64'),
          }
        : null,
    musicStorage: e.SUPABASE_URL && e.SUPABASE_SECRET_KEY ? { url: e.SUPABASE_URL, secretKey: e.SUPABASE_SECRET_KEY, bucket: e.MUSIC_BUCKET } : null,
  };
}
