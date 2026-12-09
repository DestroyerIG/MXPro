-- AlterTable
ALTER TABLE "payments" ADD COLUMN     "fee_cents" INTEGER NOT NULL DEFAULT 0;

-- AlterTable
ALTER TABLE "settings" ADD COLUMN     "service_fee_fixed_cents" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "service_fee_percent_bp" INTEGER NOT NULL DEFAULT 0;


-- Taxa nunca negativa e nunca maior que o próprio pagamento; percentual até 20%.
ALTER TABLE "payments" ADD CONSTRAINT "payments_fee_within_amount" CHECK ("fee_cents" >= 0 AND "fee_cents" <= "amount_cents");
ALTER TABLE "settings" ADD CONSTRAINT "settings_service_fee_range" CHECK ("service_fee_percent_bp" BETWEEN 0 AND 2000 AND "service_fee_fixed_cents" BETWEEN 0 AND 10000);
