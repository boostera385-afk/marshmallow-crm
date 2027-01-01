-- Purpose: start reading customer moods. Every 5 minutes, calls the `customer-mood`
-- Edge Function, but only when AI Customer Mood is on and a lead has a new customer
-- text, so a quiet run costs one small index read and no HTTP or AI call.
-- APPLYING THIS STARTS OPENAI USAGE. Apply last: after 20261231004200, after deploying
-- the Edge Function (--no-verify-jwt, see supabase/config.toml) and after publishing.
-- Same Vault + cron_secret pattern as cron_support_requests_cleanup. Idempotent.
BEGIN;
CREATE OR REPLACE FUNCTION marshmallow_private.cron_customer_mood()
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_project_url text;
  v_publishable_key text;
  v_cron_secret text;
BEGIN
  IF NOT coalesce((SELECT enabled FROM marshmallow_private.customer_mood_config), false)
     OR NOT EXISTS (SELECT 1 FROM marshmallow_private.customer_mood_queue
                     WHERE (read_through IS NULL OR latest_message_at > read_through)
                       AND (claimed_at IS NULL OR claimed_at < now() - interval '15 minutes')) THEN
    RETURN;
  END IF;
  SELECT decrypted_secret INTO v_project_url FROM vault.decrypted_secrets WHERE name = 'project_url' LIMIT 1;
  SELECT decrypted_secret INTO v_publishable_key FROM vault.decrypted_secrets WHERE name = 'publishable_key' LIMIT 1;
  SELECT CASE
      WHEN jsonb_typeof(value) = 'array' THEN value ->> 0
      WHEN jsonb_typeof(value) = 'string' THEN value #>> '{}'
      WHEN jsonb_typeof(value) = 'object' THEN value ->> 'secret'
    END INTO v_cron_secret
    FROM public.quo_ai_settings WHERE key = 'cron_secret' LIMIT 1;
  IF coalesce(v_project_url, '') = '' OR coalesce(v_publishable_key, '') = '' OR coalesce(v_cron_secret, '') = '' THEN
    RAISE WARNING 'Customer mood not invoked: project_url, publishable_key or cron_secret is missing';
    RETURN;
  END IF;
  PERFORM net.http_post(
    url := rtrim(v_project_url, '/') || '/functions/v1/customer-mood',
    headers := jsonb_build_object('Content-Type', 'application/json', 'apikey', v_publishable_key, 'x-cron-secret', v_cron_secret),
    body := '{}'::jsonb,
    timeout_milliseconds := 10000
  );
END $$;
REVOKE ALL ON FUNCTION marshmallow_private.cron_customer_mood() FROM PUBLIC, anon, authenticated;

SELECT cron.schedule('customer-mood', '*/5 * * * *', 'SELECT marshmallow_private.cron_customer_mood()');
COMMIT;

-- ROLLBACK:
--   SELECT cron.unschedule('customer-mood');
--   DROP FUNCTION IF EXISTS marshmallow_private.cron_customer_mood();
