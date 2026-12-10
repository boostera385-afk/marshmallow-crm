-- =============================================================================
-- Migration : 20261231002600_support_requests.sql
-- Purpose   : "Report an issue / Request a feature" for every CRM and Donut user,
--             alerted to a Slack channel and approved by Admin in the CRM.
--
-- WHY (manager request, 2026-12-10)
--   Fixes and ideas reached the team slowly and got lost. Every signed-in user
--   can now send one from a header button; the team sees it in Slack at once and
--   Admin approves / rejects / closes it in Settings -> Issues & Requests.
--
-- WHAT
--   1. public.support_requests: one row per request. Who sent it (name, email,
--      role) is filled in by the server from the caller's account, never from
--      the request body. Rows are written ONLY by the Edge Function `support-requests`
--      (service role); authenticated users have SELECT only:
--        - a user reads their own requests (to see the status),
--        - Admin reads all of them.
--   2. Private Storage bucket "support-screenshots" (<=3 MB, jpeg/png/webp).
--      Files are uploaded by the Edge Function; Admin and the uploader may read
--      (signed URLs). Screenshots are NOT posted to Slack: CRM screens show
--      customer names, phones and addresses.
--   3. Daily 10-day clean-up (04:37 UTC): requests that were closed (done or
--      rejected) more than 10 days ago are deleted with their screenshots by
--      the Edge Function `support-requests-cleanup` (cron secret). Open requests are
--      never deleted.
--
-- NOT CHANGED : leads, notifications, roles, other buckets or cron jobs.
--               Idempotent (IF NOT EXISTS / DROP POLICY IF EXISTS / upsert).
--
-- APPLY : supabase db push (or SQL Editor as postgres). Then deploy the Edge
--         Functions `support-requests` and `support-requests-cleanup`, and set the secret
--         SLACK_REQUESTS_WEBHOOK_URL (optional CRM_PUBLIC_URL).
--
-- ROLLBACK (deletes all requests and their screenshots metadata):
--   SELECT cron.unschedule('support-requests-cleanup');
--   DROP FUNCTION IF EXISTS marshmallow_private.cron_support_requests_cleanup();
--   DROP POLICY IF EXISTS "Admin or uploader can read support screenshots" ON storage.objects;
--   DROP TABLE IF EXISTS public.support_requests;
--   -- empty the bucket through the Storage API, then delete bucket 'support-screenshots'.
-- =============================================================================

BEGIN;

-- 1. Requests ------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.support_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  ref bigint GENERATED ALWAYS AS IDENTITY UNIQUE,
  kind text NOT NULL CHECK (kind IN ('issue', 'feature')),
  message text NOT NULL CHECK (char_length(message) BETWEEN 3 AND 4000),
  is_urgent boolean NOT NULL DEFAULT false,
  status text NOT NULL DEFAULT 'new' CHECK (status IN ('new', 'approved', 'in_progress', 'done', 'rejected')),
  source text NOT NULL CHECK (source IN ('crm', 'donut')),
  page_path text CHECK (page_path IS NULL OR char_length(page_path) <= 300),
  page_title text CHECK (page_title IS NULL OR char_length(page_title) <= 120),
  app_version text CHECK (app_version IS NULL OR char_length(app_version) <= 40),
  user_agent text CHECK (user_agent IS NULL OR char_length(user_agent) <= 300),
  screenshot_paths text[] NOT NULL DEFAULT '{}' CHECK (cardinality(screenshot_paths) <= 3),
  created_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  reporter_name text,
  reporter_email text,
  reporter_role text,
  slack_status text NOT NULL DEFAULT 'pending' CHECK (slack_status IN ('pending', 'sent', 'failed', 'not_configured')),
  slack_error text,
  reviewed_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  reviewed_by_name text,
  reviewed_at timestamptz,
  resolved_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- "My requests" and the per-user rate limit.
CREATE INDEX IF NOT EXISTS support_requests_created_by_idx ON public.support_requests (created_by, created_at DESC);
-- Admin list, newest first.
CREATE INDEX IF NOT EXISTS support_requests_created_at_idx ON public.support_requests (created_at DESC);
-- The 10-day clean-up reads closed rows by close time only.
CREATE INDEX IF NOT EXISTS support_requests_resolved_idx ON public.support_requests (resolved_at)
  WHERE status IN ('done', 'rejected');

ALTER TABLE public.support_requests ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.support_requests FROM anon, authenticated;
GRANT SELECT ON public.support_requests TO authenticated;
GRANT ALL ON public.support_requests TO service_role;

DROP POLICY IF EXISTS "Users read own requests, admin reads all" ON public.support_requests;
CREATE POLICY "Users read own requests, admin reads all"
  ON public.support_requests FOR SELECT TO authenticated
  USING (
    created_by = (SELECT auth.uid())
    OR (SELECT public.has_role((SELECT auth.uid()), 'admin'::public.app_role))
  );

-- 2. Private screenshot bucket -------------------------------------------------
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES ('support-screenshots', 'support-screenshots', false, 3145728, ARRAY['image/jpeg', 'image/png', 'image/webp'])
ON CONFLICT (id) DO UPDATE
  SET public = false,
      file_size_limit = EXCLUDED.file_size_limit,
      allowed_mime_types = EXCLUDED.allowed_mime_types;

-- Paths are <uploader uid>/<report id>/<n>.<ext>; uploads come from the server.
DROP POLICY IF EXISTS "Admin or uploader can read support screenshots" ON storage.objects;
CREATE POLICY "Admin or uploader can read support screenshots"
  ON storage.objects FOR SELECT TO authenticated
  USING (
    bucket_id = 'support-screenshots'
    AND (
      (storage.foldername(name))[1] = (SELECT auth.uid())::text
      OR (SELECT public.has_role((SELECT auth.uid()), 'admin'::public.app_role))
    )
  );

-- 3. Daily 10-day clean-up (same secrets pattern as cron_quo_webhook_events_retention)
CREATE OR REPLACE FUNCTION marshmallow_private.cron_support_requests_cleanup()
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_project_url text;
  v_publishable_key text;
  v_cron_secret text;
BEGIN
  SELECT decrypted_secret INTO v_project_url FROM vault.decrypted_secrets WHERE name = 'project_url' LIMIT 1;
  SELECT decrypted_secret INTO v_publishable_key FROM vault.decrypted_secrets WHERE name = 'publishable_key' LIMIT 1;
  SELECT CASE
      WHEN jsonb_typeof(value) = 'array' THEN value ->> 0
      WHEN jsonb_typeof(value) = 'string' THEN value #>> '{}'
      WHEN jsonb_typeof(value) = 'object' THEN value ->> 'secret'
    END INTO v_cron_secret
    FROM public.quo_ai_settings WHERE key = 'cron_secret' LIMIT 1;
  IF coalesce(v_project_url, '') = '' OR coalesce(v_publishable_key, '') = '' OR coalesce(v_cron_secret, '') = '' THEN
    RAISE WARNING 'Support request clean-up not invoked: project_url, publishable_key or cron_secret is missing';
    RETURN;
  END IF;
  PERFORM net.http_post(
    url := rtrim(v_project_url, '/') || '/functions/v1/support-requests-cleanup',
    headers := jsonb_build_object('Content-Type', 'application/json', 'apikey', v_publishable_key, 'x-cron-secret', v_cron_secret),
    body := jsonb_build_object('keep_days', 10),
    timeout_milliseconds := 60000
  );
END $$;
REVOKE ALL ON FUNCTION marshmallow_private.cron_support_requests_cleanup() FROM PUBLIC, anon, authenticated;

SELECT cron.schedule('support-requests-cleanup', '37 4 * * *', 'SELECT marshmallow_private.cron_support_requests_cleanup()');

COMMIT;
