-- CreateEnum
CREATE TYPE "TimingEventType" AS ENUM ('LAP_PASS', 'PENALTY', 'DSQ', 'UNDO', 'FINISH_FLAG', 'HEAT_START');

-- CreateEnum
CREATE TYPE "TimingSource" AS ENUM ('MANUAL', 'TRANSPONDER');

-- CreateTable
CREATE TABLE "timing_events" (
    "id" UUID NOT NULL,
    "heat_id" UUID NOT NULL,
    "registration_id" UUID,
    "type" "TimingEventType" NOT NULL,
    "device_timestamp" TIMESTAMPTZ(3) NOT NULL,
    "server_received_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "source" "TimingSource" NOT NULL,
    "device_id" TEXT NOT NULL,
    "created_by_id" UUID NOT NULL,
    "payload" JSONB NOT NULL DEFAULT '{}',

    CONSTRAINT "timing_events_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "timing_events_heat_id_device_timestamp_idx" ON "timing_events"("heat_id", "device_timestamp");

-- CreateIndex
CREATE INDEX "timing_events_heat_id_server_received_at_id_idx" ON "timing_events"("heat_id", "server_received_at", "id");

-- AddForeignKey
ALTER TABLE "timing_events" ADD CONSTRAINT "timing_events_heat_id_fkey" FOREIGN KEY ("heat_id") REFERENCES "heats"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "timing_events" ADD CONSTRAINT "timing_events_registration_id_fkey" FOREIGN KEY ("registration_id") REFERENCES "registrations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "timing_events" ADD CONSTRAINT "timing_events_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Regras de consistência (spec §5.1). Sem piloto só em eventos da bateria ou passagem com nº digitado;
-- penalidade positiva (jsonb_typeof protege o cast); UNDO sempre aponta para o evento desfeito.
ALTER TABLE "timing_events" ADD CONSTRAINT "timing_events_registration_required" CHECK ("registration_id" IS NOT NULL OR "type" IN ('HEAT_START', 'FINISH_FLAG') OR "payload" ? 'raceNumber');
ALTER TABLE "timing_events" ADD CONSTRAINT "timing_events_penalty_positive" CHECK ("type" <> 'PENALTY' OR (COALESCE(jsonb_typeof("payload"->'penaltyMs'), '') = 'number' AND ("payload"->>'penaltyMs')::numeric > 0));
ALTER TABLE "timing_events" ADD CONSTRAINT "timing_events_undo_target" CHECK ("type" <> 'UNDO' OR "payload" ? 'undoneEventId');

-- Append-only: nenhum UPDATE/DELETE em evento de tempo (correção = novo evento). TRUNCATE não dispara
-- trigger de linha; fica liberado para os testes.
CREATE FUNCTION timing_events_append_only() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'timing_events é append-only';
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER timing_events_append_only
BEFORE UPDATE OR DELETE ON "timing_events"
FOR EACH ROW EXECUTE FUNCTION timing_events_append_only();
