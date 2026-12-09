-- =============================================================================
-- AI Job in Progress: suggestion alerts and "technician says completed" ->
-- Payment Pending
-- =============================================================================
-- Business decisions (manager, 2026-12-09), resuming the check that was put on
-- hold by 20261231001800:
--   1. The customer confirms the technician contacted them -> the lead moves to
--      Job in Progress automatically with the AI marker (unchanged rule, 001500).
--   2. Only the technician confirms -> a suggestion. Until now it was only listed
--      in Notifications > AI Job in Progress, where it was missed. Now Admin and
--      Processor also get an AI alert (kind 'ai_job_suggestion') that opens as a
--      pop-up with a "Move to Job in Progress" button. It closes itself when the
--      lead leaves Scheduled, or when a later check no longer suggests the move.
--   3. NEW: the technician says the work on this job is completed -> the lead
--      moves to Payment Pending automatically, with the AI marker
--      (leads.status_source = 'ai'), an activity-log line quoting the technician,
--      and an AI alert for Admin and Processor (kind 'ai_payment_pending'), which
--      closes itself when the lead leaves Payment Pending.
--
-- What changes:
--   * job_start_eligible also accepts Job in Progress leads (start passed, within
--     the last 14 days) so the completion rule can see them. Every other guard is
--     unchanged: valid technician number different from the customer's, no
--     pending cancellation, payment or quote approval.
--   * job_start_refresh_queue queues every eligible lead (Scheduled or Job in
--     Progress); Job in Progress leads already checked are re-queued once, so a
--     "done" sent before this migration is seen.
--   * finish_job_start_check: verified "completed" quote (the technician's own
--     text or call line in his chat, from the day before the appointment on, with
--     completion wording and no "not / will / almost / coming back" wording) ->
--     'completed'. A verified problem from either side still wins and nothing
--     moves. Suggestion alerts are sent once per change of result.
--   * job_start_monitor: the panel lists AI-moved Payment Pending jobs too; accept
--     takes an optional generation (the pop-up does not know it; the server
--     still requires a current, unapplied suggestion on a Scheduled lead);
--     "Check again" also works for Job in Progress leads.
--   * New trigger leads_resolve_ai_job_alerts closes the two AI alert kinds when
--     the lead leaves the status they were about.
--
-- Not changed: mode (stays as saved; resume is 20261231002000), the agreed
-- schedule fields (never written), Paid / Partial Paid / Cancelled (never set by
-- AI), approvals, RLS policies, grants of existing tables. No lead rows are
-- updated by this migration; only private queue rows are re-queued.
--
-- Apply manually after 20261231001800 and after 20261208000000 (uses
-- marshmallow_private.notify_lead / resolve_lead_alerts / users_with_roles).
-- Deploy the job-start-monitor Edge Function from the same commit (it sends
-- completed_quote). Order does not matter: the old worker never sends it, so
-- nothing moves to Payment Pending until the new worker runs.
-- Isolated harness: supabase/tests/169_ai_job_status_resume.sql via
-- scripts/test-job-start-db.mjs. Rollback at the end.
-- =============================================================================
BEGIN;

-- 1. Eligibility: Scheduled (7 days) or Job in Progress (14 days) --------------
CREATE OR REPLACE FUNCTION marshmallow_private.job_start_eligible(l public.leads, p_tz text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
  SELECT coalesce(l.status IN ('scheduled', 'job_in_progress')
    AND marshmallow_private.schedule_phone_key(l.tech_number) IS NOT NULL
    AND marshmallow_private.schedule_phone_key(l.tech_number) IS DISTINCT FROM marshmallow_private.schedule_phone_key(l.customer_phone)
    AND l.scheduled_date IS NOT NULL
    AND ((l.scheduled_date + coalesce(l.scheduled_time_start, time '00:00')) AT TIME ZONE p_tz) <= now()
    AND l.scheduled_date >= (now() AT TIME ZONE p_tz)::date - CASE WHEN l.status = 'scheduled' THEN 7 ELSE 14 END
    AND NOT EXISTS (SELECT 1 FROM public.lead_cancellation_requests WHERE lead_id = l.id AND status = 'pending')
    AND NOT EXISTS (SELECT 1 FROM public.lead_payment_requests WHERE lead_id = l.id AND status = 'pending')
    AND NOT EXISTS (SELECT 1 FROM public.lead_quote_approval_requests WHERE lead_id = l.id AND status = 'pending'), false);
$$;
REVOKE ALL ON FUNCTION marshmallow_private.job_start_eligible(public.leads, text) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION marshmallow_private.job_start_refresh_queue(p_tz text) RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path='' AS $$
  INSERT INTO marshmallow_private.job_start_queue AS q (lead_id, seen_event_at)
  SELECT l.id, (SELECT max(v.last_message_time) FROM marshmallow_private.job_start_conversations(l) v)
  FROM public.leads l
  WHERE l.status IN ('scheduled', 'job_in_progress') AND marshmallow_private.job_start_eligible(l, p_tz)
  ON CONFLICT (lead_id) DO UPDATE SET generation = q.generation + 1, state = 'pending', available_at = now(),
    attempts = 0, lease = NULL, lease_until = NULL
  WHERE q.state = 'checked' AND EXCLUDED.seen_event_at IS NOT NULL
    AND (q.seen_event_at IS NULL OR EXCLUDED.seen_event_at > q.seen_event_at);
$$;
REVOKE ALL ON FUNCTION marshmallow_private.job_start_refresh_queue(text) FROM PUBLIC, anon, authenticated;

-- Completion wording, checked again here (defence in depth; the worker checks it
-- first). "done for today, coming back tomorrow", "almost done", "will finish"
-- and questions are not a completed job.
CREATE OR REPLACE FUNCTION marshmallow_private.job_start_completed_wording(p_text text) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path='' AS $$
  SELECT coalesce(p_text ~* '\m(done|finished|finish|completed|complete|all set|wrapped up)\M'
    AND p_text !~ '\?'
    AND p_text !~* '\m(not|never|haven''?t|hasn''?t|didn''?t|isn''?t|wasn''?t|won''?t|will|going to|gonna|plan to|almost|nearly|soon|tomorrow|later|yet|until|when|once|after|if|still|need to|needs to|have to|has to|coming back|come back|go back|return|another visit|next visit)\M', false);
$$;
REVOKE ALL ON FUNCTION marshmallow_private.job_start_completed_wording(text) FROM PUBLIC, anon, authenticated;

-- 2. Finish (worker only): SQL is the authority ------------------------------
CREATE OR REPLACE FUNCTION public.finish_job_start_check(p_input jsonb) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE
  l public.leads%rowtype; q marshmallow_private.job_start_queue%rowtype; c marshmallow_private.job_start_config%rowtype;
  r jsonb := coalesce(p_input->'result', '{}'::jsonb);
  decision text := r->>'decision';
  tech_quote text := btrim(coalesce(r->>'tech_quote', ''));
  customer_quote text := btrim(coalesce(r->>'customer_quote', ''));
  completed_quote text := btrim(coalesce(r->>'completed_quote', ''));
  block_quote text := btrim(coalesce(r->>'block_quote', ''));
  block_side text := r->>'block_side';
  since timestamptz; evidence_since timestamptz;
  tech_ok boolean := false; customer_ok boolean := false; completed_ok boolean := false; block_ok boolean := false;
  score integer := 0; outcome text; guard text; applied boolean := false;
  previous text; moved_to text; staff uuid[];
BEGIN
  SELECT * INTO c FROM marshmallow_private.job_start_config WHERE id FOR UPDATE;
  SELECT * INTO l FROM public.leads WHERE id = (p_input->>'lead_id')::uuid FOR UPDATE;
  SELECT * INTO q FROM marshmallow_private.job_start_queue WHERE lead_id = l.id FOR UPDATE;
  IF q.lease IS NULL OR q.lease IS DISTINCT FROM (p_input->>'lease')::uuid OR q.generation <> (p_input->>'generation')::integer
    OR q.lease_until < now() OR c.mode = 'off' OR marshmallow_private.schedule_ingestion_paused()
    OR c.changed_at IS DISTINCT FROM (p_input->>'config_changed_at')::timestamptz THEN
    RETURN false;
  END IF;
  IF decision IS NULL OR decision NOT IN ('checked', 'unavailable') THEN
    RAISE EXCEPTION 'Invalid assessment' USING errcode = '22023';
  END IF;
  previous := q.result->>'decision';

  IF decision = 'unavailable' THEN
    outcome := 'unavailable';
  ELSE
    since := marshmallow_private.job_start_window(l);
    -- Evidence about the visit: only from the day before the appointment on.
    evidence_since := greatest(since, ((l.scheduled_date - 1)::timestamp AT TIME ZONE c.timezone));
    tech_ok := marshmallow_private.job_start_quote_ok(l, 'technician', evidence_since, tech_quote);
    customer_ok := marshmallow_private.job_start_quote_ok(l, 'customer', evidence_since, customer_quote);
    completed_ok := marshmallow_private.job_start_completed_wording(completed_quote)
      AND marshmallow_private.job_start_quote_ok(l, 'technician', evidence_since, completed_quote);
    IF r->>'blocked' = 'true' THEN
      block_ok := block_side IN ('technician', 'customer') AND marshmallow_private.job_start_quote_ok(l, block_side, since, block_quote);
    END IF;
    -- Customer rule (2026-12-07): the customer's own confirmation decides (100);
    -- a technician-only confirmation is a suggestion for a person (60).
    score := CASE WHEN customer_ok OR completed_ok THEN 100 WHEN tech_ok THEN 60 ELSE 0 END;
    IF r->>'blocked' = 'true' AND NOT block_ok THEN
      outcome := 'needs_review'; score := 0;
      guard := 'AI reported a problem but did not quote the technician''s or customer''s own words. Check the chats.';
    ELSIF block_ok THEN
      outcome := 'blocked'; score := 0;
    ELSIF NOT marshmallow_private.job_start_eligible(l, c.timezone) THEN
      outcome := 'needs_review'; guard := 'Job is no longer eligible (status, schedule or a pending approval changed).';
    ELSIF completed_ok THEN
      -- Manager's rule (2026-12-09): the technician saying the job is completed decides.
      outcome := 'completed';
    ELSIF l.status = 'job_in_progress' THEN
      -- Already in progress: only a completion changes it.
      outcome := 'not_yet'; score := 0;
    ELSIF customer_ok THEN
      outcome := 'confirmed';
    ELSIF score >= 60 THEN
      outcome := 'suggested';
    ELSE
      outcome := 'not_yet';
    END IF;
  END IF;

  staff := marshmallow_private.users_with_roles(ARRAY['admin', 'processor']);

  -- Trial: record what the AI would do, never change the lead.
  IF outcome = 'confirmed' AND c.mode = 'on' THEN
    -- Runtime status transition only (never a migration-time repair). The flag is
    -- transaction-local and cleared straight after, so only this row is stamped.
    PERFORM set_config('marshmallow.status_source', 'ai', true);
    EXECUTE format('UPDATE %I.%I SET status = $1, cs_tag = NULL, last_edited_by_name = $2, last_edited_at = now(), updated_at = now() WHERE id = $3 AND status = $4', 'public', 'leads')
      USING 'job_in_progress', 'AI Job in Progress', l.id, 'scheduled';
    applied := FOUND;
    PERFORM set_config('marshmallow.status_source', '', true);
    IF applied THEN
      INSERT INTO public.activity_logs(user_id, user_name, action, target_type, target_id, details)
        VALUES (NULL, 'AI Job in Progress', 'status_changed', 'lead', l.id::text, jsonb_build_object(
          'target_name', l.job_id, 'job_id', l.job_id, 'customer_name', l.customer_name,
          'status_from', 'scheduled', 'status_to', 'job_in_progress', 'set_by', 'ai',
          'changes', jsonb_build_object('status', jsonb_build_object('before', 'scheduled', 'after', 'job_in_progress')),
          'message', 'AI moved ' || l.job_id || ' to Job in Progress. Customer said: "' || left(customer_quote, 200) || '".'
            || CASE WHEN tech_ok THEN ' Technician said: "' || left(tech_quote, 200) || '".' ELSE '' END
            || ' Agreed schedule unchanged.')::text);
      -- The status trigger already sent the Job in Progress alert; say it was AI.
      PERFORM marshmallow_private.notify_lead(staff, l.id, 'job_in_progress', '[Reminder] Job in Progress',
        format('AI moved "%s" (%s) to Job in Progress. Customer said: "%s"', l.customer_name, l.job_id, left(customer_quote, 150)), NULL);
    END IF;
  ELSIF outcome = 'completed' AND c.mode = 'on' THEN
    moved_to := 'payment_pending';
    PERFORM set_config('marshmallow.status_source', 'ai', true);
    EXECUTE format('UPDATE %I.%I SET status = $1, cs_tag = NULL, last_edited_by_name = $2, last_edited_at = now(), updated_at = now() WHERE id = $3 AND status = $4', 'public', 'leads')
      USING moved_to, 'AI Payment Pending', l.id, l.status;
    applied := FOUND;
    PERFORM set_config('marshmallow.status_source', '', true);
    IF applied THEN
      INSERT INTO public.activity_logs(user_id, user_name, action, target_type, target_id, details)
        VALUES (NULL, 'AI Payment Pending', 'status_changed', 'lead', l.id::text, jsonb_build_object(
          'target_name', l.job_id, 'job_id', l.job_id, 'customer_name', l.customer_name,
          'status_from', l.status, 'status_to', moved_to, 'set_by', 'ai',
          'changes', jsonb_build_object('status', jsonb_build_object('before', l.status, 'after', moved_to)),
          'message', 'AI moved ' || l.job_id || ' to Payment Pending. Technician said: "' || left(completed_quote, 200)
            || '". Agreed schedule unchanged.')::text);
      PERFORM marshmallow_private.notify_lead(staff, l.id, 'ai_payment_pending', '[AI] Payment Pending',
        format('AI moved "%s" (%s) to Payment Pending. Technician said: "%s"', l.customer_name, l.job_id, left(completed_quote, 150)), NULL);
    END IF;
  END IF;

  -- Suggestion alert: a Scheduled job a person should look at and move. Sent when
  -- the result becomes a suggestion (not again for the same result); closed when
  -- a later check no longer suggests it. An unavailable check keeps what was there.
  IF l.status = 'scheduled' AND NOT applied AND (outcome = 'suggested' OR (outcome = 'confirmed' AND c.mode = 'trial')) THEN
    IF previous IS DISTINCT FROM outcome THEN
      PERFORM marshmallow_private.notify_lead(staff, l.id, 'ai_job_suggestion', '[AI] Suggestion: Job in Progress',
        CASE WHEN outcome = 'suggested'
          THEN format('"%s" (%s): the technician says he reached the customer. Check and move it to Job in Progress. Technician said: "%s"', l.customer_name, l.job_id, left(tech_quote, 150))
          ELSE format('"%s" (%s): the customer says the technician contacted them. Trial: check and move it to Job in Progress. Customer said: "%s"', l.customer_name, l.job_id, left(customer_quote, 150)) END,
        NULL);
    END IF;
  ELSIF outcome <> 'unavailable' THEN
    PERFORM marshmallow_private.resolve_lead_alerts(l.id, ARRAY['ai_job_suggestion']);
  END IF;

  UPDATE marshmallow_private.job_start_queue SET lease = NULL, lease_until = NULL, checked_at = now(),
    result = jsonb_build_object('decision', outcome, 'score', score, 'applied', applied, 'mode', c.mode,
      'reason', left(coalesce(guard, r->>'reason', ''), 500),
      'tech_quote', CASE WHEN tech_ok THEN left(tech_quote, 300) END,
      'customer_quote', CASE WHEN customer_ok THEN left(customer_quote, 300) END,
      'completed_quote', CASE WHEN completed_ok THEN left(completed_quote, 300) END,
      'moved_to', CASE WHEN applied THEN coalesce(moved_to, 'job_in_progress') END,
      'block_quote', CASE WHEN block_ok THEN left(block_quote, 300) END,
      'block_side', CASE WHEN block_ok THEN block_side END),
    state = CASE WHEN outcome = 'unavailable' AND q.attempts < 5 THEN 'pending' ELSE 'checked' END,
    available_at = now() + make_interval(secs => least(3600, 60 * power(2, least(q.attempts, 5)))::integer)
  WHERE lead_id = l.id;
  IF p_input->>'provider_status' = '429' THEN
    UPDATE marshmallow_private.job_start_config SET cooldown_until = now() + interval '15 minutes' WHERE id;
  END IF;
  RETURN true;
END $$;
REVOKE ALL ON FUNCTION public.finish_job_start_check(jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.finish_job_start_check(jsonb) TO service_role;

-- 3. Admin / Processor: status, settings, re-check, accept a suggestion -------
CREATE OR REPLACE FUNCTION public.job_start_monitor(p_input jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE
  a text := p_input->>'action'; who text := marshmallow_private.workflow_role();
  c marshmallow_private.job_start_config%rowtype; l public.leads%rowtype; q marshmallow_private.job_start_queue%rowtype;
  reason text := btrim(coalesce(p_input->>'reason', '')); output jsonb; name text;
  off integer := greatest(least(coalesce((p_input->>'offset')::integer, 0), 100000), 0);
BEGIN
  -- Technician chats are hidden from CS Admin and CS: Admin and Processor only.
  IF auth.uid() IS NULL OR who IS NULL OR who NOT IN ('admin', 'processor') THEN
    RAISE EXCEPTION 'Admin or Processor only' USING errcode = '42501'; END IF;
  IF a IS NULL OR a NOT IN ('status', 'configure', 'retry', 'accept') THEN
    RAISE EXCEPTION 'Invalid action' USING errcode = '22023'; END IF;
  SELECT coalesce(full_name, 'Unknown user') INTO name FROM public.profiles WHERE id = auth.uid();
  SELECT * INTO c FROM marshmallow_private.job_start_config WHERE id;

  IF a = 'status' THEN
    WITH visible AS MATERIALIZED (
      SELECT j AS lead, j.id, jq.state, jq.generation, jq.checked_at, jq.result
      FROM marshmallow_private.job_start_queue jq JOIN public.leads j ON j.id = jq.lead_id
      WHERE (j.status IN ('scheduled', 'job_in_progress') OR (j.status = 'payment_pending' AND jq.result->>'decision' = 'completed'))
        AND jq.checked_at IS NOT NULL
        AND marshmallow_private.workflow_job_visible_to(auth.uid(), j)
    )
    SELECT jsonb_build_object('mode', c.mode, 'changed_at', c.changed_at, 'cooldown_until', c.cooldown_until,
      'daily_checks', CASE WHEN c.usage_date = current_date THEN c.daily_checks ELSE 0 END, 'daily_limit', 300,
      'ingestion_paused', marshmallow_private.schedule_ingestion_paused(), 'can_configure', who = 'admin',
      'total', (SELECT count(*) FROM visible),
      'rows', coalesce((SELECT jsonb_agg(page.item ORDER BY page.sort_key DESC, page.lead_id) FROM (
        SELECT v.checked_at AS sort_key, v.id AS lead_id, jsonb_build_object('lead_id', v.id, 'job_id', (v.lead).job_id,
          'status', (v.lead).status, 'status_source', (v.lead).status_source, 'customer_name', (v.lead).customer_name,
          'service_type', (v.lead).service_type, 'tech_name', (v.lead).tech_name,
          'scheduled_date', (v.lead).scheduled_date, 'scheduled_time_start', (v.lead).scheduled_time_start,
          'eligible', marshmallow_private.job_start_eligible(v.lead, c.timezone),
          'state', v.state, 'generation', v.generation, 'checked_at', v.checked_at, 'result', v.result) AS item
        FROM visible v ORDER BY v.checked_at DESC, v.id LIMIT 20 OFFSET off) page), '[]'::jsonb))
    INTO output;
    RETURN output;
  END IF;

  IF a = 'configure' THEN
    IF who <> 'admin' THEN RAISE EXCEPTION 'Admin only' USING errcode = '42501'; END IF;
    IF length(reason) NOT BETWEEN 10 AND 2000 THEN RAISE EXCEPTION 'Enter a reason (10–2000 characters)' USING errcode = '22023'; END IF;
    IF p_input->>'mode' IS NULL OR p_input->>'mode' NOT IN ('off', 'trial', 'on') THEN RAISE EXCEPTION 'Choose Off, Trial or On' USING errcode = '22023'; END IF;
    -- Off is always available as a kill switch; turning on needs the latest view.
    IF p_input->>'mode' <> 'off' AND c.changed_at IS DISTINCT FROM (p_input->>'expectedChangedAt')::timestamptz THEN
      RAISE EXCEPTION 'Setting changed. Refresh and review it before saving.' USING errcode = 'PT409'; END IF;
    UPDATE marshmallow_private.job_start_config SET mode = p_input->>'mode', changed_at = clock_timestamp() WHERE id;
    INSERT INTO public.activity_logs(user_id, user_name, action, target_type, target_id, details)
      VALUES (auth.uid(), name, 'job_start_monitor_configure', 'configuration', NULL, 'Mode ' || (p_input->>'mode') || ': ' || reason);
    RETURN jsonb_build_object('saved', true);
  END IF;

  SELECT * INTO l FROM public.leads WHERE id = (p_input->>'leadId')::uuid FOR UPDATE;
  IF NOT FOUND OR NOT marshmallow_private.workflow_job_visible_to(auth.uid(), l) THEN
    RAISE EXCEPTION 'Job is not available in your scope' USING errcode = '42501'; END IF;
  SELECT * INTO q FROM marshmallow_private.job_start_queue WHERE lead_id = l.id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'This job has not been checked yet' USING errcode = '22023'; END IF;

  IF a = 'retry' THEN
    IF l.status NOT IN ('scheduled', 'job_in_progress') THEN RAISE EXCEPTION 'Job is no longer Scheduled or In Progress' USING errcode = 'PT409'; END IF;
    UPDATE marshmallow_private.job_start_queue SET generation = generation + 1, state = 'pending', available_at = now(),
      attempts = 0, lease = NULL, lease_until = NULL WHERE lead_id = l.id;
    RETURN jsonb_build_object('saved', true);
  END IF;

  -- accept: a person confirms the AI suggestion. The panel sends the generation it
  -- showed; the pop-up does not know it, so the server still requires a current,
  -- unapplied suggestion on a Scheduled lead.
  IF l.status <> 'scheduled' THEN RAISE EXCEPTION 'Job is no longer Scheduled. Refresh.' USING errcode = 'PT409'; END IF;
  IF q.state <> 'checked' OR NOT coalesce(q.result->>'decision' IN ('suggested', 'confirmed') AND NOT coalesce((q.result->>'applied')::boolean, false), false)
    OR q.result ? 'accepted_by'
    OR (p_input ? 'generation' AND q.generation IS DISTINCT FROM (p_input->>'generation')::integer) THEN
    RAISE EXCEPTION 'The AI suggestion changed. Refresh and review it.' USING errcode = 'PT409'; END IF;
  -- A person makes this change: the AI marker is not set.
  EXECUTE format('UPDATE %I.%I SET status = $1, cs_tag = NULL, last_edited_by = $2, last_edited_by_name = $3, last_edited_at = now(), updated_at = now() WHERE id = $4 AND status = $5', 'public', 'leads')
    USING 'job_in_progress', auth.uid(), name, l.id, 'scheduled';
  UPDATE marshmallow_private.job_start_queue SET result = result || jsonb_build_object('accepted_by', name, 'accepted_at', now())
    WHERE lead_id = l.id;
  INSERT INTO public.activity_logs(user_id, user_name, action, target_type, target_id, details)
    VALUES (auth.uid(), name, 'status_changed', 'lead', l.id::text, jsonb_build_object(
      'target_name', l.job_id, 'job_id', l.job_id, 'customer_name', l.customer_name,
      'status_from', 'scheduled', 'status_to', 'job_in_progress', 'ai_suggestion', true,
      'changes', jsonb_build_object('status', jsonb_build_object('before', 'scheduled', 'after', 'job_in_progress')),
      'message', name || ' accepted the AI suggestion: ' || l.job_id || ' to Job in Progress.')::text);
  RETURN jsonb_build_object('saved', true);
END $$;
REVOKE ALL ON FUNCTION public.job_start_monitor(jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.job_start_monitor(jsonb) TO authenticated;

-- 4. AI alerts close themselves when the lead leaves that status --------------
CREATE OR REPLACE FUNCTION marshmallow_private.resolve_ai_job_alerts() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
BEGIN
  IF OLD.status = 'scheduled' THEN
    PERFORM marshmallow_private.resolve_lead_alerts(NEW.id, ARRAY['ai_job_suggestion']);
  ELSIF OLD.status = 'payment_pending' THEN
    PERFORM marshmallow_private.resolve_lead_alerts(NEW.id, ARRAY['ai_payment_pending']);
  END IF;
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION marshmallow_private.resolve_ai_job_alerts() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS leads_resolve_ai_job_alerts ON public.leads;
CREATE TRIGGER leads_resolve_ai_job_alerts AFTER UPDATE OF status ON public.leads
  FOR EACH ROW WHEN (OLD.status IS DISTINCT FROM NEW.status AND OLD.status IN ('scheduled', 'payment_pending'))
  EXECUTE FUNCTION marshmallow_private.resolve_ai_job_alerts();

-- 5. Job in Progress leads already checked: look once more for a completion ---
-- Private queue rows only (no lead rows). Nothing runs while the mode is Off.
-- Only results saved before this migration (no 'completed_quote' key), so a
-- re-apply does not re-queue jobs the new rules already checked.
UPDATE marshmallow_private.job_start_queue q SET generation = q.generation + 1, state = 'pending', available_at = now(),
  attempts = 0, lease = NULL, lease_until = NULL
FROM public.leads l
WHERE l.id = q.lead_id AND l.status = 'job_in_progress' AND q.state = 'checked'
  AND q.result IS NOT NULL AND NOT q.result ? 'completed_quote'
  AND marshmallow_private.job_start_eligible(l, (SELECT timezone FROM marshmallow_private.job_start_config WHERE id));

COMMIT;

-- =============================================================================
-- Rollback (manual, reviewed):
--   1. Turn the check Off (Notifications > AI Job in Progress) or re-apply
--      20261231001800_hold_ai_job_in_progress.sql.
--   2. DROP TRIGGER IF EXISTS leads_resolve_ai_job_alerts ON public.leads;
--      DROP FUNCTION IF EXISTS marshmallow_private.resolve_ai_job_alerts(),
--        marshmallow_private.job_start_completed_wording(text);
--   3. Re-apply, in order, from 20261231001200_ai_job_in_progress.sql:
--      job_start_eligible and job_start_refresh_queue (section 3); then
--      20261231001300 job_start_monitor; then 20261231001500 finish_job_start_check.
--   Do not bulk-revert statuses: review any AI-set Payment Pending individually
--   (activity log user "AI Payment Pending") under normal permissions. Open AI
--   alerts can be left; they close when the lead moves on, or after 3 days.
-- =============================================================================
