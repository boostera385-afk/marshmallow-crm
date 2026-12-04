-- ISOLATED fixture additions only; load after fixtures/update_requests.sql and
-- fixtures/workflow_inbox.sql. Production leads already have these columns.
ALTER TABLE public.leads ADD COLUMN IF NOT EXISTS created_at timestamptz DEFAULT now(),
  ADD COLUMN IF NOT EXISTS last_edited_by uuid, ADD COLUMN IF NOT EXISTS last_edited_by_name text,
  ADD COLUMN IF NOT EXISTS last_edited_at timestamptz;
GRANT UPDATE ON public.leads TO authenticated;
CREATE POLICY fixture_lead_update ON public.leads FOR UPDATE TO authenticated USING (true) WITH CHECK (true);
