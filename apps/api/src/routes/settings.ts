import { SETTINGS_ID } from '@mxpro/db';
import {
  type Branding,
  DEFAULT_BRANDING,
  DEFAULT_PAYMENT_SETTINGS,
  type PaymentSettingsDto,
  paymentSettingsPatchSchema,
  paymentSettingsSchema,
  updateBrandingSchema,
} from '@mxpro/shared';
import type { FastifyInstance } from 'fastify';

/** Converte a linha do banco no contrato público (só os campos de identidade visual). */
function toBranding(s: {
  brandName: string;
  brandNameAccent: string | null;
  primaryColor: string;
  logoUrl: string | null;
  publicNameDisplay: Branding['publicNameDisplay'];
}): Branding {
  return {
    brandName: s.brandName,
    brandNameAccent: s.brandNameAccent,
    primaryColor: s.primaryColor,
    logoUrl: s.logoUrl,
    publicNameDisplay: s.publicNameDisplay,
  };
}

/** AuditLog.entityId é UUID e a linha de configurações tem id inteiro: usa um UUID fixo para ela. */
const SETTINGS_AUDIT_ID = '00000000-0000-0000-0000-000000000001';

function toPaymentSettings(s: PaymentSettingsDto): PaymentSettingsDto {
  return {
    paymentMode: s.paymentMode,
    manualPixKey: s.manualPixKey,
    manualPixName: s.manualPixName,
    manualPixCity: s.manualPixCity,
    manualPixWhatsapp: s.manualPixWhatsapp,
    serviceFeePercentBp: s.serviceFeePercentBp,
    serviceFeeFixedCents: s.serviceFeeFixedCents,
  };
}

/** Identidade visual do contratante (docs/arquitetura.md §2.7). */
export async function settingsRoutes(app: FastifyInstance): Promise<void> {
  // Público: telão, página de inscrição e tela de login precisam da marca antes de qualquer login.
  app.get('/settings/branding', async (_request, reply) => {
    const settings = await app.db.settings.findUnique({ where: { id: SETTINGS_ID } });
    // Cache curto: muitas telas (telão, celulares do público) pedem a mesma coisa.
    reply.header('cache-control', 'public, max-age=60');
    return settings ? toBranding(settings) : DEFAULT_BRANDING;
  });

  app.put('/settings/branding', { preHandler: app.requireRole('ORGANIZER') }, async (request) => {
    const data = updateBrandingSchema.parse(request.body ?? {});
    const settings = await app.db.settings.upsert({
      where: { id: SETTINGS_ID },
      create: { id: SETTINGS_ID, ...data },
      update: data,
    });
    request.log.info({ userId: request.user?.id, branding: data }, 'marca do contratante alterada');
    return toBranding(settings);
  });

  // Forma de recebimento das inscrições (Financeiro): só o organizador vê e altera.
  app.get('/settings/payment', { preHandler: app.requireRole('ORGANIZER') }, async () => {
    const settings = await app.db.settings.findUnique({ where: { id: SETTINGS_ID } });
    return settings ? toPaymentSettings(settings) : DEFAULT_PAYMENT_SETTINGS;
  });

  app.put('/settings/payment', { preHandler: app.requireRole('ORGANIZER') }, async (request) => {
    // Campo omitido mantém o valor salvo; null ou "" limpa (ver paymentSettingsPatchSchema).
    const patch = paymentSettingsPatchSchema.parse(request.body ?? {});
    return app.db.$transaction(async (tx) => {
      const current = await tx.settings.findUnique({ where: { id: SETTINGS_ID } });
      const before = current ? toPaymentSettings(current) : DEFAULT_PAYMENT_SETTINGS;
      const defined = Object.fromEntries(Object.entries(patch).filter(([, v]) => v !== undefined));
      // Valida o resultado final (ex.: MANUAL_PIX exige chave, nome e cidade já salvos ou enviados).
      const data = paymentSettingsSchema.parse({ ...before, ...defined });
      const saved = await tx.settings.upsert({
        where: { id: SETTINGS_ID },
        // brandName/primaryColor não têm padrão no banco: na primeira gravação usa a marca padrão.
        create: {
          id: SETTINGS_ID,
          brandName: DEFAULT_BRANDING.brandName,
          brandNameAccent: DEFAULT_BRANDING.brandNameAccent,
          primaryColor: DEFAULT_BRANDING.primaryColor,
          ...data,
        },
        update: data,
      });
      const after = toPaymentSettings(saved);
      await tx.auditLog.create({
        data: {
          entityType: 'settings',
          entityId: SETTINGS_AUDIT_ID,
          action: 'settings.payment.update',
          before: { ...before },
          after: { ...after },
          userId: request.user?.id ?? null,
        },
      });
      return after;
    });
  });
}
