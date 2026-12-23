-- ISOLATED fixture for 20261231003100_opr_notes_access. Load after
-- fixtures/operator_safe_leads.sql. Never apply to a Supabase project.
-- Policies and trigger mirror production (pg_policies read 2026-12-23); the leads
-- policy keeps only the branches these checks use.
ALTER TABLE public.leads ENABLE ROW LEVEL SECURITY;
GRANT SELECT ON public.leads TO authenticated;
CREATE POLICY "Lead visibility by role" ON public.leads FOR SELECT TO authenticated USING (
  public.has_role(auth.uid(),'admin') OR public.has_role(auth.uid(),'processor')
  OR (public.has_role(auth.uid(),'opr') AND status='urgent_job' AND cs_tag IS NULL)
  OR (public.has_role(auth.uid(),'opr_admin') AND status='urgent_job')
  OR (public.has_role(auth.uid(),'cs_admin') AND status<>'paid')
  OR created_by = auth.uid());
CREATE POLICY "Regular OPR cannot read leads directly" ON public.leads AS RESTRICTIVE FOR SELECT TO authenticated USING (
  NOT public.has_role(auth.uid(),'opr') OR public.has_role(auth.uid(),'opr_admin')
  OR public.has_role(auth.uid(),'admin') OR public.has_role(auth.uid(),'processor')
  OR public.has_role(auth.uid(),'cs_admin') OR public.has_role(auth.uid(),'customer_service'));

CREATE TABLE public.profiles(
  id uuid PRIMARY KEY, full_name text, can_add_manual_leads boolean NOT NULL DEFAULT false,
  can_manage_users boolean DEFAULT false, is_quotation_master boolean DEFAULT false,
  can_view_tech_report boolean NOT NULL DEFAULT false, can_edit_processor_notes boolean NOT NULL DEFAULT false);
GRANT SELECT, UPDATE ON public.profiles TO authenticated;
CREATE FUNCTION public.protect_profile_privilege_flags() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RETURN NEW; END $$;
CREATE TRIGGER protect_profile_privilege_flags BEFORE INSERT OR UPDATE ON public.profiles
  FOR EACH ROW EXECUTE FUNCTION public.protect_profile_privilege_flags();

CREATE TABLE public.lead_notes(
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), lead_id uuid NOT NULL REFERENCES public.leads(id),
  user_id uuid, note_type text NOT NULL, content text NOT NULL);
ALTER TABLE public.lead_notes ENABLE ROW LEVEL SECURITY;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.lead_notes TO authenticated;
CREATE POLICY "Read notes for accessible leads" ON public.lead_notes FOR SELECT TO authenticated
  USING (EXISTS (SELECT 1 FROM public.leads WHERE leads.id = lead_notes.lead_id));
CREATE POLICY "Author can insert notes for accessible leads" ON public.lead_notes FOR INSERT TO authenticated
  WITH CHECK (user_id = auth.uid() AND EXISTS (SELECT 1 FROM public.leads WHERE leads.id = lead_notes.lead_id));
CREATE POLICY "Author or admin can update notes" ON public.lead_notes FOR UPDATE TO authenticated
  USING (user_id = auth.uid() OR public.has_role(auth.uid(),'admin'))
  WITH CHECK (user_id = auth.uid() OR public.has_role(auth.uid(),'admin'));
CREATE POLICY "Author or admin can delete notes" ON public.lead_notes FOR DELETE TO authenticated
  USING (user_id = auth.uid() OR public.has_role(auth.uid(),'admin'));
CREATE POLICY "Regular OPR cannot read CS notes" ON public.lead_notes AS RESTRICTIVE FOR SELECT TO authenticated USING (
  note_type IS DISTINCT FROM 'cs' OR NOT public.has_role(auth.uid(),'opr') OR public.has_role(auth.uid(),'admin')
  OR public.has_role(auth.uid(),'opr_admin') OR public.has_role(auth.uid(),'processor')
  OR public.has_role(auth.uid(),'cs_admin') OR public.has_role(auth.uid(),'customer_service'));

-- 01 opr, 02 opr_admin, 03 admin come from the base fixture.
INSERT INTO public.user_roles VALUES
  ('18000000-0000-4000-8000-000000000004','processor'),('18000000-0000-4000-8000-000000000005','cs_admin'),
  ('18000000-0000-4000-8000-000000000006','customer_service'),('18000000-0000-4000-8000-000000000007','opr');
INSERT INTO public.profiles(id, full_name) SELECT user_id, role::text FROM public.user_roles;
-- a1 urgent and untagged (operator lead), a2 tagged, a3 not urgent
INSERT INTO public.leads(id, status, cs_tag) VALUES
  ('18000000-0000-4000-8000-0000000000a1','urgent_job',NULL),
  ('18000000-0000-4000-8000-0000000000a2','urgent_job','follow_up'),
  ('18000000-0000-4000-8000-0000000000a3','job_done',NULL),
  ('18000000-0000-4000-8000-0000000000a4','urgent_job',NULL);
INSERT INTO public.lead_notes(lead_id, user_id, note_type, content)
SELECT l.id, '18000000-0000-4000-8000-000000000003', t, 'admin ' || t
FROM public.leads l CROSS JOIN unnest(ARRAY['opr','cs','processor','general']) t WHERE l.id <> '18000000-0000-4000-8000-0000000000a4';
