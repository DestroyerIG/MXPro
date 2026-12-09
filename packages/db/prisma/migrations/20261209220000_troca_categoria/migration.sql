-- CreateEnum
CREATE TYPE "PaymentPurpose" AS ENUM ('ENTRY', 'CATEGORY_DIFFERENCE');

-- AlterTable
ALTER TABLE "payments" ADD COLUMN     "purpose" "PaymentPurpose" NOT NULL DEFAULT 'ENTRY';

-- AlterTable
ALTER TABLE "registrations" ADD COLUMN     "refunded_cents" INTEGER NOT NULL DEFAULT 0;


-- Troca de categoria (pedido do contratante, 09/12/2026): o devolvido nunca é negativo.
ALTER TABLE "registrations" ADD CONSTRAINT "registrations_refunded_not_negative" CHECK ("refunded_cents" >= 0);
