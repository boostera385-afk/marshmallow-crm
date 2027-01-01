-- ISOLATED fixture only. Runs after fixtures/lead_contact_events.sql. Synthetic records.
ALTER TABLE public.leads ADD COLUMN job_id text;
ALTER TABLE public.profiles ADD COLUMN full_name text;
UPDATE public.profiles SET full_name = 'User ' || right(id::text, 1);
ALTER TABLE public.quo_messages ADD COLUMN text text;
CREATE TABLE public.navigation_permissions (user_id uuid, nav_section text, allowed boolean, UNIQUE (user_id, nav_section));
CREATE TABLE public.activity_logs (id uuid DEFAULT gen_random_uuid(), user_id uuid, user_name text, action text, target_type text, target_id text, details text);
CREATE FUNCTION public.has_role(uuid, public.app_role) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
  SELECT EXISTS (SELECT 1 FROM public.user_roles WHERE user_id = $1 AND role = $2) $$;
-- Production lets CS Admin read open leads; the base fixture does not.
CREATE POLICY fixture_cs_admin ON public.leads FOR SELECT TO authenticated USING (
  public.has_role(auth.uid(), 'cs_admin') AND status NOT IN ('paid', 'job_done', 'cancelled'));
GRANT USAGE ON SCHEMA marshmallow_private TO service_role;
CREATE PUBLICATION supabase_realtime;
-- Stand-ins for pg_cron, pg_net and Vault, for the timer migration.
CREATE SCHEMA cron; CREATE SCHEMA net; CREATE SCHEMA vault;
CREATE TABLE cron.job (jobname text PRIMARY KEY, schedule text, command text);
CREATE FUNCTION cron.schedule(text, text, text) RETURNS void LANGUAGE sql AS $$
  INSERT INTO cron.job VALUES ($1, $2, $3) ON CONFLICT (jobname) DO UPDATE SET schedule = $2, command = $3 $$;
CREATE TABLE net.calls (url text, headers jsonb);
CREATE FUNCTION net.http_post(url text, headers jsonb, body jsonb, timeout_milliseconds integer) RETURNS bigint LANGUAGE sql AS $$
  INSERT INTO net.calls VALUES (url, headers); SELECT 1::bigint $$;
CREATE TABLE vault.decrypted_secrets (name text, decrypted_secret text);
INSERT INTO vault.decrypted_secrets VALUES ('project_url', 'https://synthetic.invalid/'), ('publishable_key', 'synthetic');
CREATE TABLE public.quo_ai_settings (key text UNIQUE, value jsonb);
INSERT INTO public.quo_ai_settings VALUES ('cron_secret', '"synthetic-secret"');
