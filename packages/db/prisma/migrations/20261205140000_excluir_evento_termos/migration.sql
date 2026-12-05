-- Exclusão de evento (ADR 0011), ajustes da revisão:
-- 1) O vínculo do termo com a inscrição só pode ser solto (registration_id → NULL) pela exclusão do evento dessa
--    inscrição, isto é, dentro da transação que ligou `mxpro.purge_event` com o id do evento. UPDATE comum é recusado.
-- 2) A chave é comparada sem diferenciar maiúsculas (UUID em maiúsculas na URL continua sendo o mesmo evento).

CREATE FUNCTION consents_keep_registration() RETURNS trigger AS $$
DECLARE
  purge text := lower(current_setting('mxpro.purge_event', true));
BEGIN
  IF OLD."registration_id" IS NOT NULL AND NEW."registration_id" IS NULL THEN
    IF purge IS NULL OR purge = '' OR NOT EXISTS (
      SELECT 1 FROM "registrations" r WHERE r."id" = OLD."registration_id" AND r."event_id"::text = purge
    ) THEN
      RAISE EXCEPTION 'o vínculo do termo com a inscrição só sai ao excluir o evento';
    END IF;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER consents_keep_registration
BEFORE UPDATE ON "consents"
FOR EACH ROW EXECUTE FUNCTION consents_keep_registration();

CREATE OR REPLACE FUNCTION timing_events_append_only() RETURNS trigger AS $$
DECLARE
  purge text := lower(current_setting('mxpro.purge_event', true));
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
  purge text := lower(current_setting('mxpro.purge_event', true));
BEGIN
  IF TG_OP = 'DELETE' AND purge IS NOT NULL AND purge <> '' AND EXISTS (
    SELECT 1 FROM "event_categories" ec WHERE ec."id" = OLD."event_category_id" AND ec."event_id"::text = purge
  ) THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION 'enduro_stage_times é append-only';
END;
$$ LANGUAGE plpgsql;
