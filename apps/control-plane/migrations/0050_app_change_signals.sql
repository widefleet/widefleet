-- Open app pages refresh when the app changes. Each write records the apps it changed for its
-- transaction, whichever code path makes it; the control plane reads them before commit and
-- signals the apps' pages once the transaction has committed.
CREATE FUNCTION widefleet_record_changed_app(changed uuid) RETURNS void LANGUAGE plpgsql AS $$
DECLARE
  recorded text := coalesce(current_setting('widefleet.changed_apps', true), '');
BEGIN
  IF changed IS NOT NULL AND position(changed::text IN recorded) = 0 THEN
    PERFORM set_config('widefleet.changed_apps', concat_ws(',', nullif(recorded, ''), changed::text), true);
  END IF;
END;
$$;
--> statement-breakpoint
CREATE FUNCTION widefleet_record_app_change() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  changed jsonb;
  target jsonb;
BEGIN
  IF TG_OP = 'DELETE' THEN changed := to_jsonb(OLD); ELSE changed := to_jsonb(NEW); END IF;

  IF TG_TABLE_NAME = 'app' THEN
    PERFORM widefleet_record_changed_app((changed->>'id')::uuid);
    -- A preview's parent lists it. A removed preview's row no longer names its parent later.
    PERFORM widefleet_record_changed_app((changed->>'parent_id')::uuid);
  ELSIF TG_TABLE_NAME = 'deployment_event' THEN
    PERFORM widefleet_record_changed_app(app_id) FROM deployment
      WHERE id = (changed->>'deployment_id')::uuid;
  ELSE
    PERFORM widefleet_record_changed_app((changed->>'app_id')::uuid);
  END IF;

  -- An operation can apply to several apps, such as a runtime release.
  IF TG_TABLE_NAME = 'cloudflare_operation' AND jsonb_typeof(changed->'targets') = 'array' THEN
    FOR target IN SELECT jsonb_array_elements(changed->'targets') LOOP
      PERFORM widefleet_record_changed_app((target->>'appId')::uuid);
    END LOOP;
  END IF;

  RETURN NULL;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER app_record_change AFTER INSERT OR UPDATE OR DELETE ON "app"
FOR EACH ROW EXECUTE FUNCTION widefleet_record_app_change();
--> statement-breakpoint
CREATE TRIGGER app_grant_record_change AFTER INSERT OR UPDATE OR DELETE ON "app_grant"
FOR EACH ROW EXECUTE FUNCTION widefleet_record_app_change();
--> statement-breakpoint
CREATE TRIGGER artifact_record_change AFTER INSERT OR UPDATE OR DELETE ON "artifact"
FOR EACH ROW EXECUTE FUNCTION widefleet_record_app_change();
--> statement-breakpoint
CREATE TRIGGER deployment_record_change AFTER INSERT OR UPDATE OR DELETE ON "deployment"
FOR EACH ROW EXECUTE FUNCTION widefleet_record_app_change();
--> statement-breakpoint
CREATE TRIGGER deployment_event_record_change AFTER INSERT OR UPDATE OR DELETE ON "deployment_event"
FOR EACH ROW EXECUTE FUNCTION widefleet_record_app_change();
--> statement-breakpoint
-- An agent renews its job's lease while it works, which pages do not show.
CREATE TRIGGER job_record_change AFTER INSERT OR UPDATE OF state, result, finished_at OR DELETE ON "job"
FOR EACH ROW EXECUTE FUNCTION widefleet_record_app_change();
--> statement-breakpoint
CREATE TRIGGER cloudflare_operation_record_change AFTER INSERT OR UPDATE OR DELETE ON "cloudflare_operation"
FOR EACH ROW EXECUTE FUNCTION widefleet_record_app_change();
--> statement-breakpoint
CREATE TRIGGER app_build_record_change AFTER INSERT OR UPDATE OR DELETE ON "app_build"
FOR EACH ROW EXECUTE FUNCTION widefleet_record_app_change();
