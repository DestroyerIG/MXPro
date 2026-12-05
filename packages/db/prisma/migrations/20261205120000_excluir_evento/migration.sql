-- Exclusão completa de evento (ADR 0011).
--
-- `timing_events` e `enduro_stage_times` continuam append-only: UPDATE é sempre recusado e DELETE também,
-- EXCETO dentro da transação que exclui um evento inteiro. Essa transação liga
--   SELECT set_config('mxpro.purge_event', '<eventId>', true)   -- vale só até o fim da transação
-- e o DELETE só passa se a linha for DESSE evento. Fora disso, o comportamento é o de antes.
-- `current_setting(..., true)` devolve NULL (nunca ligado na sessão) ou '' (ligado numa transação anterior).

CREATE OR REPLACE FUNCTION timing_events_append_only() RETURNS trigger AS $$
DECLARE
  purge text := current_setting('mxpro.purge_event', true);
BEGIN
  IF TG_OP = 'DELETE' AND purge IS NOT NULL AND purge <> '' AND EXISTS (
    SELECT 1 FROM "heats" h WHERE h."id" = OLD."heat_id" AND h."event_id"::text = purge
  ) THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION 'timing_events é append-only';
END;
$$ LANGUAGE plpgsql;

CREATE OR REPLACE FUNCTION enduro_stage_times_append_only() RETURNS trigger AS $$
DECLARE
  purge text := current_setting('mxpro.purge_event', true);
BEGIN
  IF TG_OP = 'DELETE' AND purge IS NOT NULL AND purge <> '' AND EXISTS (
    SELECT 1 FROM "event_categories" ec WHERE ec."id" = OLD."event_category_id" AND ec."event_id"::text = purge
  ) THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION 'enduro_stage_times é append-only';
END;
$$ LANGUAGE plpgsql;

-- Consentimentos (LGPD) ficam quando o evento é excluído: o termo de responsabilidade perde o vínculo com a
-- inscrição apagada (`registration_id` vira NULL), mas a prova do aceite continua. A coluna já é anulável; a regra
-- "termo sempre de uma inscrição" passa a valer só na GRAVAÇÃO (trigger), e a política de privacidade continua
-- nunca tendo inscrição.
ALTER TABLE "consents" DROP CONSTRAINT "consents_registration_only_for_waiver";
ALTER TABLE "consents" ADD CONSTRAINT "consents_registration_only_for_waiver"
  CHECK ("kind" = 'LIABILITY_WAIVER' OR "registration_id" IS NULL);

CREATE FUNCTION consents_waiver_needs_registration() RETURNS trigger AS $$
BEGIN
  IF NEW."kind" = 'LIABILITY_WAIVER' AND NEW."registration_id" IS NULL THEN
    RAISE EXCEPTION 'termo de responsabilidade precisa de uma inscrição';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER consents_waiver_needs_registration
BEFORE INSERT ON "consents"
FOR EACH ROW EXECUTE FUNCTION consents_waiver_needs_registration();
