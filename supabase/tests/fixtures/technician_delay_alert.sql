-- ISOLATED fixture only. Runs after fixtures/lead_contact_events.sql and fixtures/customer_mood.sql. Synthetic records.
ALTER TABLE public.leads ADD COLUMN customer_name text, ADD COLUMN address text, ADD COLUMN city text, ADD COLUMN state text,
  ADD COLUMN zip_code text, ADD COLUMN tech_name text, ADD COLUMN tech_number text, ADD COLUMN tech_series_number integer,
  ADD COLUMN scheduled_date date, ADD COLUMN scheduled_time_start time, ADD COLUMN scheduled_time_end time;
CREATE TABLE public.quo_phone_numbers (id uuid PRIMARY KEY, quo_phone_number_id text, number text, active boolean DEFAULT true);
ALTER TABLE public.quo_conversations ADD COLUMN number_id uuid, ADD COLUMN last_message_at timestamptz;
CREATE TABLE public.notifications (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid, title text, message text, lead_id uuid,
  read boolean NOT NULL DEFAULT false, kind text, entity_id uuid, created_at timestamptz DEFAULT now());
-- Copies of the production helpers.
CREATE FUNCTION marshmallow_private.caller_role() RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
  SELECT ur.role::text FROM public.user_roles ur WHERE ur.user_id = auth.uid() LIMIT 1 $$;
CREATE FUNCTION marshmallow_private.schedule_ingestion_paused() RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
  SELECT coalesce((SELECT value='true'::jsonb FROM public.quo_ai_settings WHERE key='quo_webhook_ingestion_paused'),false) $$;
