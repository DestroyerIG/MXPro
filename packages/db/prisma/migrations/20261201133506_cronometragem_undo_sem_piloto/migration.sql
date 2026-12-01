-- UNDO de HEAT_START/FINISH_FLAG não tem piloto: a regra "sem inscrição" passa a aceitar UNDO também.
ALTER TABLE "timing_events" DROP CONSTRAINT "timing_events_registration_required";
ALTER TABLE "timing_events" ADD CONSTRAINT "timing_events_registration_required" CHECK ("registration_id" IS NOT NULL OR "type" IN ('HEAT_START', 'FINISH_FLAG', 'UNDO') OR "payload" ? 'raceNumber');
