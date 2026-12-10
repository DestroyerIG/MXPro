-- AlterTable
ALTER TABLE "registrations" ADD COLUMN     "whatsapp" VARCHAR(13);

-- Só dígitos: 55 + DDD (sem 0) + 8 ou 9 dígitos. A API normaliza antes de gravar.
ALTER TABLE "registrations" ADD CONSTRAINT "registrations_whatsapp_format" CHECK ("whatsapp" IS NULL OR "whatsapp" ~ '^55[1-9][0-9][0-9]{8,9}$');
