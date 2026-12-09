-- ISOLATED fixture additions only; load after fixtures/job_start.sql. Adds the
-- production columns/tables the notification migrations (20261207000000,
-- 20261208000000) touch, so AI Job in Progress alerts run through the real
-- notify_lead / resolve_lead_alerts and lead status trigger. Never apply to a
-- Supabase project.
ALTER TABLE public.leads ADD COLUMN IF NOT EXISTS quote_requested_by uuid,
  ADD COLUMN IF NOT EXISTS expected_completion_date date;
CREATE TABLE IF NOT EXISTS public.lead_operator_assignments(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  lead_id uuid REFERENCES public.leads(id), operator_user_id uuid);
ALTER TABLE public.lead_cancellation_requests ADD COLUMN IF NOT EXISTS id uuid DEFAULT gen_random_uuid(),
  ADD COLUMN IF NOT EXISTS requested_by uuid, ADD COLUMN IF NOT EXISTS requested_by_role text;
ALTER TABLE public.lead_payment_requests ADD COLUMN IF NOT EXISTS id uuid DEFAULT gen_random_uuid(),
  ADD COLUMN IF NOT EXISTS requested_by uuid, ADD COLUMN IF NOT EXISTS requested_by_role text;
CREATE TABLE IF NOT EXISTS public.fixture_sheets_health(status text, consecutive_failures int, failed_jobs int, queue_depth int, last_error_message text);
CREATE OR REPLACE FUNCTION public.get_sheets_sync_health(p integer) RETURNS SETOF public.fixture_sheets_health LANGUAGE sql STABLE AS $$
  SELECT * FROM public.fixture_sheets_health LIMIT 1;
$$;
