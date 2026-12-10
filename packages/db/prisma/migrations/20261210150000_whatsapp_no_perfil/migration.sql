-- O WhatsApp passa da inscrição para o cadastro do piloto: um número por pessoa, editável em "Meu perfil".

-- AlterTable
ALTER TABLE "users" ADD COLUMN     "whatsapp" VARCHAR(13);

-- Mesmo formato de antes: 55 + DDD (sem 0) + 8 ou 9 dígitos.
ALTER TABLE "users" ADD CONSTRAINT "users_whatsapp_format" CHECK ("whatsapp" IS NULL OR "whatsapp" ~ '^55[1-9][0-9][0-9]{8,9}$');

-- Leva o número mais recente que cada piloto informou nas inscrições.
UPDATE "users" u
SET "whatsapp" = latest."whatsapp"
FROM (
  SELECT DISTINCT ON ("pilot_id") "pilot_id", "whatsapp"
  FROM "registrations"
  WHERE "whatsapp" IS NOT NULL
  ORDER BY "pilot_id", "created_at" DESC
) latest
WHERE u."id" = latest."pilot_id";

-- AlterTable (a CHECK da coluna cai junto)
ALTER TABLE "registrations" DROP COLUMN "whatsapp";
