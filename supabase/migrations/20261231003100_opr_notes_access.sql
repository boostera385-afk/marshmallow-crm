-- =============================================================================
-- Migration : 20261231003100_opr_notes_access.sql
-- Applied   : NOT YET (apply only with explicit approval)
-- Purpose   : Let Operators read, add and edit their own OPR notes, behind a
--             per-user Feature Access switch that is ON by default.
--
-- DEFECT
--   Every lead_notes policy checks EXISTS (SELECT 1 FROM leads ...), evaluated
--   under the caller's own leads RLS. 20261216000000 denied a plain OPR any
--   direct leads read (customer privacy), so that check is always false for
--   them: they cannot see the OPR Notes thread and every note they add is
--   refused, although the CRM shows them the thread and the composer.
--
-- WHAT THIS DOES
--   1. profiles.can_write_opr_notes (boolean, NOT NULL, default TRUE).
--   2. protect_profile_privilege_flags() also guards that flag, so an Operator
--      whose access was switched off cannot switch it back on.
--   3. public.can_write_opr_notes(): false only for an operator (opr/opr_admin
--      with no admin/processor role) whose switch is off.
--   4. marshmallow_private.my_operator_lead_ids(): ids of the leads a plain OPR
--      is served by get_operator_safe_leads() (urgent_job, untagged). Same
--      WHERE clause; keep both in step. Empty for everyone else.
--   5. PERMISSIVE SELECT / INSERT policies on lead_notes for note_type 'opr' on
--      those leads. Own-note UPDATE already exists ("Author or admin can update
--      notes") and starts working once the row is readable.
--   6. RESTRICTIVE INSERT / UPDATE / DELETE policies: 'opr' notes need (3).
--      This is what enforces the switch for OPR Admin, who reads leads directly.
--
--   Unchanged: direct leads reads stay denied to a plain OPR; CS, processor and
--   general threads stay closed to them; admin, processor, CS and CS Admin
--   access. Nobody gains the right to edit another user's note.
--
-- LAYERS
--   UI            : Settings Feature Access switch; NoteThread composer / pencil
--   frontend perms: src/lib/access.ts :: canWriteOprNotes()
--   RLS           : policies (5) and (6)
--   edge funcs    : none write lead_notes as the caller
--   types         : regenerate src/integrations/supabase/types.ts after apply
--   Donut         : no note threads in the extension - no counterpart
--
-- HARNESS : node scripts/test-opr-notes-access-db.mjs <PGlite dir>  (isolated)
--           supabase/tests/182_opr_notes_access.sql
--
-- -----------------------------------------------------------------------------
-- ROLLBACK - Operators lose OPR Notes again.
-- -----------------------------------------------------------------------------
/*
DROP POLICY IF EXISTS "Operators read OPR notes on their leads" ON public.lead_notes;
DROP POLICY IF EXISTS "Operators add OPR notes on their leads" ON public.lead_notes;
DROP POLICY IF EXISTS "OPR note inserts need OPR Notes access" ON public.lead_notes;
DROP POLICY IF EXISTS "OPR note updates need OPR Notes access" ON public.lead_notes;
DROP POLICY IF EXISTS "OPR note deletes need OPR Notes access" ON public.lead_notes;
DROP FUNCTION IF EXISTS marshmallow_private.my_operator_lead_ids();
DROP FUNCTION IF EXISTS public.can_write_opr_notes();
-- Restore protect_profile_privilege_flags() from
-- supabase/migrations/20261220000000_processor_notes_edit_grant.sql (section 2)
-- BEFORE dropping the column, or every non-admin profiles write will fail.
ALTER TABLE public.profiles DROP COLUMN IF EXISTS can_write_opr_notes;
*/
-- =============================================================================


-- 1 : the switch, on for existing and new users ---------------------------------
ALTER TABLE public.profiles
  ADD COLUMN IF NOT EXISTS can_write_opr_notes boolean NOT NULL DEFAULT true;


-- 2 : no self-grant ---------------------------------------------------------------
--     Same body as live production (captured 2026-12-23 via pg_get_functiondef)
--     plus can_write_opr_notes in both UPDATE comparisons. It is not in the
--     INSERT check because true is the default for a new profile.
CREATE OR REPLACE FUNCTION public.protect_profile_privilege_flags()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  v_caller uuid := auth.uid();
  v_can_manage boolean;
BEGIN
  IF v_caller IS NULL THEN
    RETURN NEW;
  END IF;

  IF public.has_role(v_caller, 'admin'::public.app_role) THEN
    RETURN NEW;
  END IF;

  IF TG_OP = 'INSERT' THEN
    IF NEW.can_add_manual_leads
       OR NEW.can_manage_users
       OR NEW.is_quotation_master
       OR NEW.can_view_tech_report
       OR NEW.can_edit_processor_notes THEN
      RAISE EXCEPTION 'Not permitted to set privilege flags';
    END IF;
    RETURN NEW;
  END IF;

  IF NEW.can_add_manual_leads   IS NOT DISTINCT FROM OLD.can_add_manual_leads
     AND NEW.can_manage_users   IS NOT DISTINCT FROM OLD.can_manage_users
     AND NEW.is_quotation_master IS NOT DISTINCT FROM OLD.is_quotation_master
     AND NEW.can_view_tech_report IS NOT DISTINCT FROM OLD.can_view_tech_report
     AND NEW.can_edit_processor_notes IS NOT DISTINCT FROM OLD.can_edit_processor_notes
     AND NEW.can_write_opr_notes IS NOT DISTINCT FROM OLD.can_write_opr_notes THEN
    RETURN NEW;
  END IF;

  SELECT can_manage_users INTO v_can_manage FROM public.profiles WHERE id = v_caller;

  IF public.has_role(v_caller, 'cs_admin'::public.app_role)
     AND v_can_manage IS TRUE
     AND public.has_role(NEW.id, 'customer_service'::public.app_role)
     AND NEW.id <> v_caller
     AND NEW.can_add_manual_leads IS DISTINCT FROM OLD.can_add_manual_leads
     AND NEW.can_manage_users    IS NOT DISTINCT FROM OLD.can_manage_users
     AND NEW.is_quotation_master IS NOT DISTINCT FROM OLD.is_quotation_master
     AND NEW.can_view_tech_report IS NOT DISTINCT FROM OLD.can_view_tech_report
     AND NEW.can_edit_processor_notes IS NOT DISTINCT FROM OLD.can_edit_processor_notes
     AND NEW.can_write_opr_notes IS NOT DISTINCT FROM OLD.can_write_opr_notes THEN
    RETURN NEW;
  END IF;

  RAISE EXCEPTION 'Not permitted to change privilege flags';
END;
$$;


-- 3 : is the caller's switch on --------------------------------------------------
CREATE OR REPLACE FUNCTION public.can_write_opr_notes()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT NOT (
           public.has_role(auth.uid(), 'opr'::public.app_role)
           OR public.has_role(auth.uid(), 'opr_admin'::public.app_role)
         )
      OR public.has_role(auth.uid(), 'admin'::public.app_role)
      OR public.has_role(auth.uid(), 'processor'::public.app_role)
      OR EXISTS (
           SELECT 1 FROM public.profiles p
            WHERE p.id = auth.uid() AND p.can_write_opr_notes
         );
$$;

REVOKE ALL ON FUNCTION public.can_write_opr_notes() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.can_write_opr_notes() TO authenticated, service_role;


-- 4 : the leads a plain Operator is served ------------------------------------------
--     Returns ids only, so it exposes nothing get_operator_safe_leads() does not.
CREATE OR REPLACE FUNCTION marshmallow_private.my_operator_lead_ids()
RETURNS uuid[]
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT COALESCE(array_agg(l.id), '{}'::uuid[])
    FROM public.leads l
   WHERE l.status = 'urgent_job'
     AND l.cs_tag IS NULL
     AND (SELECT public.has_role(auth.uid(), 'opr'::public.app_role))
     AND NOT (SELECT public.has_role(auth.uid(), 'opr_admin'::public.app_role));
$$;

REVOKE ALL ON FUNCTION marshmallow_private.my_operator_lead_ids() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION marshmallow_private.my_operator_lead_ids() TO authenticated;


-- 5 : read and add in the OPR thread ----------------------------------------------------
--     (SELECT fn()) runs each helper once per statement, not once per note.
DROP POLICY IF EXISTS "Operators read OPR notes on their leads" ON public.lead_notes;
CREATE POLICY "Operators read OPR notes on their leads" ON public.lead_notes
  AS PERMISSIVE FOR SELECT TO authenticated
  USING (
    note_type = 'opr'
    AND lead_id = ANY ((SELECT marshmallow_private.my_operator_lead_ids())::uuid[])
  );

DROP POLICY IF EXISTS "Operators add OPR notes on their leads" ON public.lead_notes;
CREATE POLICY "Operators add OPR notes on their leads" ON public.lead_notes
  AS PERMISSIVE FOR INSERT TO authenticated
  WITH CHECK (
    note_type = 'opr'
    AND user_id = (SELECT auth.uid())
    AND lead_id = ANY ((SELECT marshmallow_private.my_operator_lead_ids())::uuid[])
  );


-- 6 : the switch, for every write path ------------------------------------------------------
DROP POLICY IF EXISTS "OPR note inserts need OPR Notes access" ON public.lead_notes;
CREATE POLICY "OPR note inserts need OPR Notes access" ON public.lead_notes
  AS RESTRICTIVE FOR INSERT TO authenticated
  WITH CHECK (note_type IS DISTINCT FROM 'opr' OR (SELECT public.can_write_opr_notes()));

DROP POLICY IF EXISTS "OPR note updates need OPR Notes access" ON public.lead_notes;
CREATE POLICY "OPR note updates need OPR Notes access" ON public.lead_notes
  AS RESTRICTIVE FOR UPDATE TO authenticated
  USING (note_type IS DISTINCT FROM 'opr' OR (SELECT public.can_write_opr_notes()))
  WITH CHECK (note_type IS DISTINCT FROM 'opr' OR (SELECT public.can_write_opr_notes()));

DROP POLICY IF EXISTS "OPR note deletes need OPR Notes access" ON public.lead_notes;
CREATE POLICY "OPR note deletes need OPR Notes access" ON public.lead_notes
  AS RESTRICTIVE FOR DELETE TO authenticated
  USING (note_type IS DISTINCT FROM 'opr' OR (SELECT public.can_write_opr_notes()));
