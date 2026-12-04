-- CreateEnum
CREATE TYPE "RegistrationSource" AS ENUM ('PUBLIC', 'MANUAL');

-- CreateEnum
CREATE TYPE "ConsentMethod" AS ENUM ('ONLINE', 'PAPER');

-- AlterTable
ALTER TABLE "consents" ADD COLUMN     "method" "ConsentMethod" NOT NULL DEFAULT 'ONLINE',
ADD COLUMN     "recorded_by_id" UUID;

-- AlterTable
ALTER TABLE "registrations" ADD COLUMN     "source" "RegistrationSource" NOT NULL DEFAULT 'PUBLIC';

-- AlterTable
ALTER TABLE "users" ALTER COLUMN "email" DROP NOT NULL,
ALTER COLUMN "password_hash" DROP NOT NULL;

-- CreateTable
CREATE TABLE "enduro_stage_times" (
    "id" UUID NOT NULL,
    "event_category_id" UUID NOT NULL,
    "day" VARCHAR(10) NOT NULL,
    "registration_id" UUID NOT NULL,
    "special_key" VARCHAR(20) NOT NULL,
    "time_ms" INTEGER,
    "reason" TEXT,
    "created_by_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "enduro_stage_times_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "enduro_stage_times_event_category_id_day_registration_id_sp_idx" ON "enduro_stage_times"("event_category_id", "day", "registration_id", "special_key", "created_at");

-- AddForeignKey
ALTER TABLE "consents" ADD CONSTRAINT "consents_recorded_by_id_fkey" FOREIGN KEY ("recorded_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "enduro_stage_times" ADD CONSTRAINT "enduro_stage_times_event_category_id_fkey" FOREIGN KEY ("event_category_id") REFERENCES "event_categories"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "enduro_stage_times" ADD CONSTRAINT "enduro_stage_times_registration_id_fkey" FOREIGN KEY ("registration_id") REFERENCES "registrations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "enduro_stage_times" ADD CONSTRAINT "enduro_stage_times_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Append-only: nenhum UPDATE/DELETE em tempo de especial (correção = novo registro). TRUNCATE fica
-- liberado para os testes.
CREATE FUNCTION enduro_stage_times_append_only() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'enduro_stage_times é append-only';
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER enduro_stage_times_append_only
BEFORE UPDATE OR DELETE ON "enduro_stage_times"
FOR EACH ROW EXECUTE FUNCTION enduro_stage_times_append_only();
