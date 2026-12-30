-- =============================================================================
-- Migration : 20261231003500_new_schedule_tag_notes.sql
-- Applied   : NOT YET (apply only with explicit approval)
-- Purpose   : Hover notes for the "Customer Require New Schedule" tag
--             (leads.cs_tag = 'confirmation_sent'), set by a person or by the AI.
--
-- REQUEST (2026-12-30): the tag did not say who set it, when, or what day and time
--   the customer wants. A manual tag change was not recorded with its author, and
--   the AI kept the customer's words only in an alert and the activity log.
--
-- WHAT
--   1. public.lead_new_schedule_notes: one row per lead for its CURRENT tag (source,
--      who, when, the schedule requirement saved before the tag, a note, and for AI
--      the customer's words and the day/time the AI read from them).
--   2. Trigger leads_capture_new_schedule_tag starts a fresh row each time the tag is
--      set, so notes of an earlier request never show for a new one.
--   3. finish_schedule_check: body of 20261202000000 (same as production on
--      2026-12-30) plus one UPDATE of that row. Decisions, guards, alerts and logs
--      are unchanged. The worker's extra fields are optional: an old worker works.
--
-- ACCESS: read = Admin, Processor, CS Admin, CS who can read the lead (the policy
--   reads public.leads as the caller, so lead RLS applies). Write = the note text
--   only, by Admin, CS Admin, CS while the lead has the tag; the author and time are
--   stamped here, not sent by the browser. OPR, OPR Admin and anon: nothing.
-- NOT CHANGED: lead data, lead RLS, statuses, the agreed schedule, the saved schedule
--   requirement, AI modes. Not in the realtime publication (read on hover only).
--   Leads already carrying the tag have no row: the CRM says so. Idempotent.
--
-- APPLY  : after 20261231003400; BEFORE deploying schedule-confirmation-monitor.
-- HARNESS: supabase/tests/183_quote_approved_awaiting_and_schedule_notes.sql and
--   160_schedule_confirmation_monitor.sql
--   (node scripts/test-schedule-notes-db.mjs <pglite dir>, isolated only).
-- ROLLBACK (manual, reviewed): re-run section 2 of 20261202000000 (finish function),
--   then DROP TRIGGER IF EXISTS leads_capture_new_schedule_tag ON public.leads;
--   DROP FUNCTION IF EXISTS marshmallow_private.capture_new_schedule_tag();
--   The table can stay (dropping it loses the notes people typed). The CRM then
--   shows "details unavailable" on the hover card; tags keep working.
-- =============================================================================
BEGIN;

-- 1. The notes ------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.lead_new_schedule_notes (
  lead_id uuid PRIMARY KEY REFERENCES public.leads(id) ON DELETE CASCADE,
  source text NOT NULL CHECK (source IN ('person', 'ai')),
  set_by uuid,
  set_by_name text,
  set_at timestamptz NOT NULL DEFAULT now(),
  requirement_at_set text,
  note text CONSTRAINT lead_new_schedule_notes_note_length CHECK (char_length(note) <= 500),
  note_by uuid,
  note_by_name text,
  note_at timestamptz,
  customer_quote text,
  customer_quote_at timestamptz,
  requested_schedule text
);
COMMENT ON TABLE public.lead_new_schedule_notes IS
  'Hover notes for the current Customer Require New Schedule tag of a lead. Written by triggers and finish_schedule_check; people may change only the note.';
ALTER TABLE public.lead_new_schedule_notes ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.lead_new_schedule_notes FROM PUBLIC, anon, authenticated;
GRANT SELECT, UPDATE (note) ON public.lead_new_schedule_notes TO authenticated;
GRANT ALL ON public.lead_new_schedule_notes TO service_role;

DROP POLICY IF EXISTS "Office roles read notes of leads they can read" ON public.lead_new_schedule_notes;
CREATE POLICY "Office roles read notes of leads they can read" ON public.lead_new_schedule_notes
  FOR SELECT TO authenticated USING (
    ((SELECT public.has_role((SELECT auth.uid()), 'admin'::public.app_role))
      OR (SELECT public.has_role((SELECT auth.uid()), 'processor'::public.app_role))
      OR (SELECT public.has_role((SELECT auth.uid()), 'cs_admin'::public.app_role))
      OR (SELECT public.has_role((SELECT auth.uid()), 'customer_service'::public.app_role)))
    AND EXISTS (SELECT 1 FROM public.leads l WHERE l.id = lead_id));

DROP POLICY IF EXISTS "Roles that set the tag write its note" ON public.lead_new_schedule_notes;
CREATE POLICY "Roles that set the tag write its note" ON public.lead_new_schedule_notes
  FOR UPDATE TO authenticated USING (
    ((SELECT public.has_role((SELECT auth.uid()), 'admin'::public.app_role))
      OR (SELECT public.has_role((SELECT auth.uid()), 'cs_admin'::public.app_role))
      OR (SELECT public.has_role((SELECT auth.uid()), 'customer_service'::public.app_role)))
    AND EXISTS (SELECT 1 FROM public.leads l WHERE l.id = lead_id AND l.cs_tag = 'confirmation_sent'));

-- Who wrote the note and when is decided here, never by the browser.
CREATE OR REPLACE FUNCTION marshmallow_private.stamp_new_schedule_note() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  NEW.note := nullif(btrim(NEW.note), '');
  IF NEW.note IS NULL THEN
    NEW.note_by := NULL; NEW.note_by_name := NULL; NEW.note_at := NULL;
  ELSIF NEW.note IS DISTINCT FROM OLD.note THEN
    NEW.note_by := auth.uid();
    NEW.note_by_name := coalesce((SELECT nullif(btrim(p.full_name), '') FROM public.profiles p WHERE p.id = auth.uid()), 'Unknown user');
    NEW.note_at := now();
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION marshmallow_private.stamp_new_schedule_note() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS lead_new_schedule_notes_stamp ON public.lead_new_schedule_notes;
CREATE TRIGGER lead_new_schedule_notes_stamp BEFORE UPDATE OF note ON public.lead_new_schedule_notes
  FOR EACH ROW EXECUTE FUNCTION marshmallow_private.stamp_new_schedule_note();

-- 2. A fresh row each time the tag is set ------------------------------------------
CREATE OR REPLACE FUNCTION marshmallow_private.capture_new_schedule_tag() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE by_ai boolean := NEW.cs_tag_source IS NOT DISTINCT FROM 'ai';
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.cs_tag IS NOT DISTINCT FROM OLD.cs_tag THEN RETURN NULL; END IF;
  INSERT INTO public.lead_new_schedule_notes AS n (lead_id, source, set_by, set_by_name, set_at, requirement_at_set)
  VALUES (NEW.id, CASE WHEN by_ai THEN 'ai' ELSE 'person' END,
    CASE WHEN NOT by_ai THEN auth.uid() END,
    CASE WHEN NOT by_ai THEN (SELECT nullif(btrim(p.full_name), '') FROM public.profiles p WHERE p.id = auth.uid()) END,
    now(), nullif(btrim(CASE WHEN TG_OP = 'UPDATE' THEN OLD.customer_schedule_requirements END), ''))
  ON CONFLICT (lead_id) DO UPDATE SET source = EXCLUDED.source, set_by = EXCLUDED.set_by, set_by_name = EXCLUDED.set_by_name,
    set_at = EXCLUDED.set_at, requirement_at_set = EXCLUDED.requirement_at_set,
    note = NULL, note_by = NULL, note_by_name = NULL, note_at = NULL,
    customer_quote = NULL, customer_quote_at = NULL, requested_schedule = NULL;
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION marshmallow_private.capture_new_schedule_tag() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS leads_capture_new_schedule_tag ON public.leads;
CREATE TRIGGER leads_capture_new_schedule_tag AFTER INSERT OR UPDATE OF cs_tag ON public.leads
  FOR EACH ROW WHEN (NEW.cs_tag = 'confirmation_sent')
  EXECUTE FUNCTION marshmallow_private.capture_new_schedule_tag();

-- 3. The AI adds the customer's words and the day/time it read ----------------------
CREATE OR REPLACE FUNCTION public.finish_schedule_check(p_input jsonb) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE
  l public.leads%rowtype; q marshmallow_private.schedule_monitor_queue%rowtype;
  c marshmallow_private.schedule_monitor_config%rowtype; conv public.quo_conversations%rowtype;
  users uuid[]; applied boolean := false; conv_found boolean;
  decision text := p_input->'result'->>'decision';
  quote text := btrim(coalesce(p_input->'result'->>'quote', ''));
  guard text := NULL; details text; schedule_text text;
  new_tag text; tag_label text; event_name text; title text; log_action text;
BEGIN
  SELECT * INTO c FROM marshmallow_private.schedule_monitor_config WHERE id FOR UPDATE;
  SELECT * INTO l FROM public.leads WHERE id = (p_input->>'lead_id')::uuid FOR UPDATE;
  SELECT * INTO q FROM marshmallow_private.schedule_monitor_queue WHERE lead_id = l.id FOR UPDATE;
  IF q.lease IS NULL OR q.lease IS DISTINCT FROM (p_input->>'lease')::uuid OR q.generation <> (p_input->>'generation')::integer
    OR q.lease_until < now() OR c.mode = 'off' OR marshmallow_private.schedule_ingestion_paused()
    OR c.mode IS DISTINCT FROM p_input->>'mode' OR c.changed_at IS DISTINCT FROM (p_input->>'config_changed_at')::timestamptz THEN
    RETURN false;
  END IF;
  IF decision IS NULL OR decision NOT IN ('confirmed', 'new_schedule_needed', 'needs_review', 'unavailable') THEN
    RAISE EXCEPTION 'Invalid assessment' USING errcode = '22023';
  END IF;

  -- Deterministic authority, independent of the AI's answer. Both tag-changing
  -- decisions need the same proof: the customer's own words in this job's chat.
  IF decision IN ('confirmed', 'new_schedule_needed') THEN
    SELECT * INTO conv FROM public.quo_conversations WHERE id = (q.evidence->>'conversation_id')::uuid;
    conv_found := FOUND;
    IF NOT marshmallow_private.schedule_eligible(l) THEN
      guard := 'Job is no longer eligible (status, tag or a pending approval changed).';
    ELSIF q.evidence IS NULL OR NOT conv_found OR NOT marshmallow_private.schedule_conversation_matches(conv, l) THEN
      guard := 'The customer conversation no longer matches this job.';
    ELSIF marshmallow_private.schedule_waiting_matches(conv.id) > 1 THEN
      guard := 'This customer has more than one job waiting for schedule confirmation.';
    ELSIF (q.evidence->>'message_time')::timestamptz NOT BETWEEN greatest(q.entered_at, now() - interval '24 hours') AND now() + interval '5 minutes' THEN
      guard := 'The latest message is too old to act on.';
    ELSIF NOT marshmallow_private.schedule_quote_is_customer(conv, l, q.entered_at, quote) THEN
      guard := 'The AI did not quote the customer''s own words from a text or call.';
    END IF;
    IF guard IS NOT NULL THEN decision := 'needs_review'; END IF;
  END IF;

  IF decision IN ('confirmed', 'new_schedule_needed') AND c.mode = 'automatic' THEN
    IF decision = 'confirmed' THEN
      new_tag := 'ready_to_schedule'; tag_label := 'Ready to schedule'; event_name := 'schedule_ready';
      title := 'AI: Customer confirmed schedule — Ready to schedule'; log_action := 'schedule_confirmation_tag_applied';
    ELSE
      new_tag := 'confirmation_sent'; tag_label := 'Customer Require New Schedule'; event_name := 'schedule_new_needed';
      title := 'AI: Customer requires new schedule'; log_action := 'schedule_new_schedule_tag_applied';
    END IF;
    PERFORM set_config('marshmallow.cs_tag_source', 'ai', true);
    EXECUTE format('UPDATE %I.%I SET cs_tag=$1 WHERE id=$2 AND cs_tag=$3', 'public', 'leads')
      USING new_tag, l.id, 'waiting_schedule_confirmation';
    PERFORM set_config('marshmallow.cs_tag_source', '', true);
    applied := true;

    -- The hover notes row was just created by leads_capture_new_schedule_tag; add what
    -- the customer said and the day/time the AI read from it. Advisory text only.
    IF decision = 'new_schedule_needed' THEN
      UPDATE public.lead_new_schedule_notes SET
        customer_quote = nullif(left(quote, 300), ''),
        customer_quote_at = CASE WHEN pg_input_is_valid(coalesce(p_input->'result'->>'quote_at', ''), 'timestamptz')
          THEN (p_input->'result'->>'quote_at')::timestamptz END,
        requested_schedule = nullif(left(btrim(coalesce(p_input->'result'->>'requested_schedule', '')), 120), '')
      WHERE lead_id = l.id AND source = 'ai';
    END IF;

    schedule_text := coalesce(nullif(btrim(l.customer_schedule_requirements), ''),
      nullif(concat_ws(' ', l.scheduled_date::text, to_char(l.scheduled_time_start, 'HH24:MI')), ''), 'Not saved');
    details := concat_ws(E'\n',
      'Job ID: ' || l.job_id,
      'Customer: ' || coalesce(nullif(btrim(l.customer_name), ''), 'Unknown'),
      'Service: ' || coalesce(nullif(btrim(l.service_type), ''), 'Not set'),
      CASE WHEN nullif(btrim(concat_ws(', ', nullif(btrim(l.city), ''), nullif(btrim(l.state), ''))), '') IS NOT NULL
        THEN 'Location: ' || concat_ws(', ', nullif(btrim(l.city), ''), nullif(btrim(l.state), '')) END,
      'Schedule: ' || left(schedule_text, 200),
      'Customer said: "' || left(quote, 200) || '"',
      'Tag changed by AI: Waiting for CX for schedule confirmation -> ' || tag_label);

    SELECT array_agg(DISTINCT ur.user_id) INTO users FROM public.user_roles ur WHERE (
      ur.role::text IN ('admin', 'processor', 'cs_admin') OR (ur.role::text = 'customer_service' AND (
        l.created_by = ur.user_id OR l.assigned_cs = ur.user_id
        OR EXISTS (SELECT 1 FROM public.lead_shares s WHERE s.lead_id = l.id AND s.shared_with_user_id = ur.user_id))))
      AND marshmallow_private.workflow_job_visible_to(ur.user_id, l);
    PERFORM marshmallow_private.workflow_notify(users, event_name, title, details, l.id, l.job_id, NULL, NULL, q.generation);
    INSERT INTO public.activity_logs(user_id, user_name, action, target_type, target_id, details)
      VALUES (NULL, 'AI schedule confirmation', log_action, 'lead', l.id::text,
        'AI changed tag Waiting for CX for schedule confirmation -> ' || tag_label || '. Customer said: "' || left(quote, 300)
        || '" (latest message ' || (q.evidence->>'id') || '). Status and agreed schedule unchanged.');
  END IF;

  UPDATE marshmallow_private.schedule_monitor_queue SET lease = NULL, lease_until = NULL, checked_at = now(),
    result = jsonb_build_object('decision', decision,
      'reason', left(coalesce(guard, p_input->'result'->>'reason', ''), 500),
      'quote', nullif(left(quote, 300), ''), 'evidence_id', q.evidence->>'id', 'applied', applied),
    state = CASE WHEN decision = 'unavailable' AND q.attempts < 5 THEN 'pending' ELSE 'checked' END,
    available_at = now() + make_interval(secs => least(3600, 60 * power(2, least(q.attempts, 5)))::integer)
  WHERE lead_id = l.id;
  IF p_input->>'provider_status' = '429' THEN
    UPDATE marshmallow_private.schedule_monitor_config SET cooldown_until = now() + interval '15 minutes' WHERE id;
  END IF;
  RETURN true;
END $$;
REVOKE ALL ON FUNCTION public.finish_schedule_check(jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.finish_schedule_check(jsonb) TO service_role;

COMMIT;
