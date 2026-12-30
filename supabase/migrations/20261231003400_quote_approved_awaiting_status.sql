-- =============================================================================
-- Migration : 20261231003400_quote_approved_awaiting_status.sql
-- Applied   : NOT YET (apply only with explicit approval)
-- Purpose   : New lead status "Quote Approved – Awaiting" (quote_approved_awaiting):
--             the quote sent after the technician's visit is approved and the job
--             waits to be scheduled.
--
-- REQUEST (Processor, 2026-12-30): approved jobs stayed in Post Visit-Quote
--   Sent-Waiting, so nobody could see which ones were ready for the next step.
--
-- WHAT: leads.status is plain text (no enum / check), so the value itself needs no
--   schema change. Lead RLS excludes statuses by name: Admin, Processor, CS Admin
--   and the owning CS see it like Post Visit-Quote Sent-Waiting; OPR and OPR Admin
--   keep only what they see today. Only copilot_visible_statuses() lists statuses
--   by name, so the new one is added there (nothing else in it changes).
--
-- NOT CHANGED: lead data, RLS, grants, triggers, approval gates, schedules.
-- Idempotent (CREATE OR REPLACE). Skipped where the Copilot functions are absent.
-- HARNESS : supabase/tests/183_quote_approved_awaiting_and_schedule_notes.sql
--           (node scripts/test-schedule-notes-db.mjs <pglite dir>, isolated only).
-- ROLLBACK: re-run section 11 of 20261231002900_tech_conversate_cx_status.sql.
--   Leads already in 'quote_approved_awaiting' must first be moved by a person
--   (reviewed plan) before the CRM stops showing the status.
-- =============================================================================
DO $do$
BEGIN
  IF to_regprocedure('public.copilot_status_visible(text,text)') IS NOT NULL THEN
    EXECUTE $fn$
CREATE OR REPLACE FUNCTION public.copilot_visible_statuses() RETURNS text[]
LANGUAGE sql STABLE SECURITY INVOKER SET search_path='' AS $$
 SELECT COALESCE(array_agg(s),ARRAY[]::text[]) FROM unnest(ARRAY[
  'waiting_complete_details','urgent_job','quote_sent_waiting','post_visit_quote_sent_waiting','quote_approved_awaiting',
  'post_visit_confirmation','activate_customer','quote_sent_need_follow_up','needs_quote','tech_making_quote',
  'quote_change','waiting_customer_response','need_tech','scheduled','tech_conversate_cx','job_in_progress','needs_reschedule',
  'job_done','payment_pending','cancellation_requested','cancelled','paid','partial_paid','payment_requested',
  'scammed','pending_to_send','quote_updated']) s WHERE public.copilot_status_visible(s,NULL);
$$;
$fn$;
  END IF;
END $do$;
