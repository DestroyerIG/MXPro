-- CreateEnum
CREATE TYPE "PaymentMode" AS ENUM ('MERCADO_PAGO', 'MANUAL_PIX');

-- AlterTable
ALTER TABLE "settings" ADD COLUMN     "manual_pix_city" TEXT,
ADD COLUMN     "manual_pix_key" TEXT,
ADD COLUMN     "manual_pix_name" TEXT,
ADD COLUMN     "manual_pix_whatsapp" TEXT,
ADD COLUMN     "payment_mode" "PaymentMode" NOT NULL DEFAULT 'MERCADO_PAGO';
