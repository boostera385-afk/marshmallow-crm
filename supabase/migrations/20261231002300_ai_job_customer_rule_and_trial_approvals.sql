-- =============================================================================
-- Migration : 20261231002300_ai_job_customer_rule_and_trial_approvals.sql
-- Purpose   : Fix the AI Job in Progress customer rule and make every Trial result
--             a person's approval (Job in Progress and Payment Pending).
--
-- DEFECT (accuracy review 2026-12-09, read-only): 4 of 9 AI moves correct. The
--   customer rule accepted bare acknowledgements of our own scheduling messages
--   ("Ok", "Ok thx", "Okay, great!", "Ok.") and "Amazon arrived late" as "the
--   customer confirmed the technician contacted them". LD-AYNEXA and LD-GNB96B
--   were moved to Job in Progress although the technician had not come. Mode was
--   set to Trial by 20261231002200; the office fixes those leads by hand.
--
-- WHAT
--   1. marshmallow_private.job_start_acknowledgement_only(text): IMMUTABLE check
--      for words that only acknowledge.
--   2. finish_job_start_check (body applied by 20261231001900, three edits):
--      * a customer quote never counts when it is acknowledgement-only;
--      * a customer quote must be from the appointment day on (was: day before);
--      * Trial + technician says completed -> approval alert 'ai_payment_suggestion'
--        ("[AI] Approval: Payment Pending") for Admin and Processor, once per
--        change of result; closed when the result is no longer 'completed'.
--      Trial + customer confirms / technician only -> 'ai_job_suggestion' (unchanged).
--   3. job_start_monitor (body applied by 20261231002100) accept:
--      * 'completed' (not applied) on a Scheduled or Job in Progress lead ->
--        Payment Pending, made by the person (no AI marker), logged;
--      * otherwise unchanged (Scheduled -> Job in Progress);
--      * optional 'to' (the target the pop-up showed) must match the server's.
--      Same callers: Admin and Processor (both may set Payment Pending in the
--      CRM); same scope check; CS still refused.
--   4. resolve_ai_job_alerts / trigger: 'ai_payment_suggestion' closes when the
--      lead leaves Scheduled or Job in Progress.
--
-- NOT CHANGED: mode (stays Trial), technician wording rules, completion wording,
--   problem (blocked) rule, eligibility, the agreed schedule, RLS, grants.
--   Never moves a lead itself (no UPDATE public.leads outside the existing
--   runtime paths). Idempotent (CREATE OR REPLACE, DROP TRIGGER IF EXISTS).
--
-- DEPLOY WITH: Edge Function job-start-monitor from the same commit (same
--   acknowledgement rule and stricter customer wording in the AI step).
-- HARNESS: supabase/tests/171_ai_job_customer_rule_trial_approvals.sql
--   (node scripts/test-job-start-db.mjs <pglite dir>).
-- ROLLBACK: re-run section 2 (finish_job_start_check) and section 4 (trigger) of
--   20261231001900_ai_job_status_resume.sql and 20261231002100_ai_status_explain.sql
--   (job_start_monitor); DROP FUNCTION
--   marshmallow_private.job_start_acknowledgement_only(text). Open
--   'ai_payment_suggestion' alerts can stay (they close when the lead moves).
-- =============================================================================

BEGIN;

-- 1. Acknowledgement-only words are not a confirmation ------------------------
CREATE OR REPLACE FUNCTION marshmallow_private.job_start_acknowledgement_only(p_text text) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path='' AS $$
  -- True when the words only acknowledge ("Ok", "Ok thx", "Okay, great!",
  -- "Thanks", "Sure", "Will do", "Sounds good", an emoji): they reply to our
  -- message and do not say the technician contacted the customer. Kept in step
  -- with ACKNOWLEDGEMENT_ONLY in supabase/functions/_shared/job-start.ts.
  SELECT btrim(regexp_replace(lower(coalesce(p_text, '')), '[^a-z ]+', ' ', 'g')) = ''
    OR btrim(regexp_replace(regexp_replace(lower(coalesce(p_text, '')), '[^a-z ]+', ' ', 'g'), '\s+', ' ', 'g'))
       ~ '^((ok|okay|okey|okk|kk|k|alright|alrighty|all right|sure|great|perfect|cool|nice|good|fine|noted|got it|understood|sounds good|sound good|will do|no problem|np|awesome|amazing|wonderful|excellent|thanks|thank you|thank u|thx|ty|tysm|appreciate it|much appreciated|you re welcome|welcome|have a good day|have a nice day|bye|see you)( |$))+$'
$$;
REVOKE ALL ON FUNCTION marshmallow_private.job_start_acknowledgement_only(text) FROM PUBLIC, anon, authenticated;

-- 2. Customer rule fix + Trial approval for Payment Pending --------------------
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
  since timestamptz; evidence_since timestamptz; customer_since timestamptz;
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
    -- 20261231002300: the customer's confirmation must be from the appointment day
    -- on (the day before is scheduling talk) and must say something: a bare
    -- acknowledgement ("Ok", "Ok thx", "Okay, great!") of our own message is not
    -- a confirmation that the technician contacted them.
    customer_since := greatest(since, (l.scheduled_date::timestamp AT TIME ZONE c.timezone));
    tech_ok := marshmallow_private.job_start_quote_ok(l, 'technician', evidence_since, tech_quote);
    customer_ok := NOT marshmallow_private.job_start_acknowledgement_only(customer_quote)
      AND marshmallow_private.job_start_quote_ok(l, 'customer', customer_since, customer_quote);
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

  -- Trial approval (20261231002300): the technician says the job is completed ->
  -- Admin and Processor get an approval alert to move it to Payment Pending (the
  -- AI moves nothing in Trial). Sent once per change of result; closed when a
  -- later check no longer says completed or the lead's status changes.
  IF outcome = 'completed' AND c.mode = 'trial' AND NOT applied AND l.status IN ('scheduled', 'job_in_progress') THEN
    IF previous IS DISTINCT FROM outcome THEN
      PERFORM marshmallow_private.notify_lead(staff, l.id, 'ai_payment_suggestion', '[AI] Approval: Payment Pending',
        format('"%s" (%s): the technician says the job is completed. Trial: check and move it to Payment Pending. Technician said: "%s"',
          l.customer_name, l.job_id, left(completed_quote, 150)), NULL);
    END IF;
  ELSIF outcome <> 'unavailable' THEN
    PERFORM marshmallow_private.resolve_lead_alerts(l.id, ARRAY['ai_payment_suggestion']);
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

-- 3. accept also approves Payment Pending --------------------------------------
CREATE OR REPLACE FUNCTION public.job_start_monitor(p_input jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE
  a text := p_input->>'action'; who text := marshmallow_private.workflow_role();
  c marshmallow_private.job_start_config%rowtype; l public.leads%rowtype; q marshmallow_private.job_start_queue%rowtype;
  reason text := btrim(coalesce(p_input->>'reason', '')); output jsonb; name text; target text;
  off integer := greatest(least(coalesce((p_input->>'offset')::integer, 0), 100000), 0);
BEGIN
  -- Technician chats are hidden from CS Admin and CS: Admin and Processor only.
  IF auth.uid() IS NULL OR who IS NULL OR who NOT IN ('admin', 'processor') THEN
    RAISE EXCEPTION 'Admin or Processor only' USING errcode = '42501'; END IF;
  IF a IS NULL OR a NOT IN ('status', 'explain', 'configure', 'retry', 'accept') THEN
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

  -- explain (read-only, 20261231002100): why the AI set this lead's current
  -- status, for the AI tag's hover card. Same caller and scope checks as the
  -- panel; no row locks and no writes.
  IF a = 'explain' THEN
    IF coalesce(p_input->>'leadId', '') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
      RAISE EXCEPTION 'Invalid lead' USING errcode = '22023'; END IF;
    SELECT * INTO l FROM public.leads WHERE id = (p_input->>'leadId')::uuid;
    IF NOT FOUND OR NOT marshmallow_private.workflow_job_visible_to(auth.uid(), l) THEN
      RAISE EXCEPTION 'Job is not available in your scope' USING errcode = '42501'; END IF;
    SELECT jsonb_build_object('lead_id', l.id, 'job_id', l.job_id, 'status', l.status, 'status_source', l.status_source,
      -- The AI's own log line for the current status (newest first, through the
      -- activity_logs (target_type, target_id, created_at) index). Corrections and
      -- moves made by a person are never shown as AI decisions.
      'move', CASE WHEN l.status_source = 'ai' THEN (
        SELECT jsonb_build_object('at', m.created_at, 'by', m.user_name, 'status_from', m.d->>'status_from',
          'status_to', m.d->>'status_to', 'message', m.d->>'message')
        FROM (SELECT x.created_at, x.user_name, x.details::jsonb AS d FROM public.activity_logs x
              WHERE x.target_type = 'lead' AND x.target_id = l.id::text AND x.user_id IS NULL
                AND x.user_name IN ('AI Job in Progress', 'AI Payment Pending')
                AND pg_input_is_valid(x.details, 'jsonb')
              ORDER BY x.created_at DESC LIMIT 20) m
        WHERE jsonb_typeof(m.d) = 'object' AND m.d->>'set_by' = 'ai' AND m.d->>'status_to' = l.status
        ORDER BY m.created_at DESC LIMIT 1) END,
      'last_check', (SELECT jsonb_build_object('checked_at', jq.checked_at, 'decision', jq.result->>'decision',
          'reason', jq.result->>'reason') FROM marshmallow_private.job_start_queue jq
        WHERE jq.lead_id = l.id AND jq.checked_at IS NOT NULL))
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

  -- accept: a person approves the AI result. A suggestion / customer confirmation
  -- on a Scheduled lead -> Job in Progress; the technician saying the job is
  -- completed (Trial) on a Scheduled or Job in Progress lead -> Payment Pending
  -- (20261231002300). The panel sends the generation it showed and the pop-up the
  -- target it showed ('to'); the server still requires a current, unapplied result.
  name := coalesce(name, 'Unknown user');
  IF q.state <> 'checked' OR NOT coalesce(q.result->>'decision' IN ('suggested', 'confirmed', 'completed') AND NOT coalesce((q.result->>'applied')::boolean, false), false)
    OR q.result ? 'accepted_by'
    OR (p_input ? 'generation' AND q.generation IS DISTINCT FROM (p_input->>'generation')::integer) THEN
    RAISE EXCEPTION 'The AI suggestion changed. Refresh and review it.' USING errcode = 'PT409'; END IF;
  IF q.result->>'decision' = 'completed' THEN
    IF l.status NOT IN ('scheduled', 'job_in_progress') THEN RAISE EXCEPTION 'Job is no longer Scheduled or In Progress. Refresh.' USING errcode = 'PT409'; END IF;
    target := 'payment_pending';
  ELSE
    IF l.status <> 'scheduled' THEN RAISE EXCEPTION 'Job is no longer Scheduled. Refresh.' USING errcode = 'PT409'; END IF;
    target := 'job_in_progress';
  END IF;
  IF p_input ? 'to' AND p_input->>'to' IS DISTINCT FROM target THEN
    RAISE EXCEPTION 'The AI suggestion changed. Refresh and review it.' USING errcode = 'PT409'; END IF;
  -- A person makes this change: the AI marker is not set.
  EXECUTE format('UPDATE %I.%I SET status = $1, cs_tag = NULL, last_edited_by = $2, last_edited_by_name = $3, last_edited_at = now(), updated_at = now() WHERE id = $4 AND status = $5', 'public', 'leads')
    USING target, auth.uid(), name, l.id, l.status;
  UPDATE marshmallow_private.job_start_queue SET result = result || jsonb_build_object('accepted_by', name, 'accepted_at', now())
    WHERE lead_id = l.id;
  INSERT INTO public.activity_logs(user_id, user_name, action, target_type, target_id, details)
    VALUES (auth.uid(), name, 'status_changed', 'lead', l.id::text, jsonb_build_object(
      'target_name', l.job_id, 'job_id', l.job_id, 'customer_name', l.customer_name,
      'status_from', l.status, 'status_to', target, 'ai_suggestion', true,
      'changes', jsonb_build_object('status', jsonb_build_object('before', l.status, 'after', target)),
      'message', name || ' accepted the AI suggestion: ' || l.job_id || ' to '
        || CASE target WHEN 'payment_pending' THEN 'Payment Pending' ELSE 'Job in Progress' END || '.')::text);
  RETURN jsonb_build_object('saved', true, 'status', target);
END $$;
REVOKE ALL ON FUNCTION public.job_start_monitor(jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.job_start_monitor(jsonb) TO authenticated;

-- 4. Approval alerts close themselves when the lead's status changes ----------
CREATE OR REPLACE FUNCTION marshmallow_private.resolve_ai_job_alerts() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
BEGIN
  IF OLD.status = 'scheduled' THEN
    PERFORM marshmallow_private.resolve_lead_alerts(NEW.id, ARRAY['ai_job_suggestion', 'ai_payment_suggestion']);
  ELSIF OLD.status = 'job_in_progress' THEN
    PERFORM marshmallow_private.resolve_lead_alerts(NEW.id, ARRAY['ai_payment_suggestion']);
  ELSIF OLD.status = 'payment_pending' THEN
    PERFORM marshmallow_private.resolve_lead_alerts(NEW.id, ARRAY['ai_payment_pending']);
  END IF;
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION marshmallow_private.resolve_ai_job_alerts() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS leads_resolve_ai_job_alerts ON public.leads;
CREATE TRIGGER leads_resolve_ai_job_alerts AFTER UPDATE OF status ON public.leads
  FOR EACH ROW WHEN (OLD.status IS DISTINCT FROM NEW.status AND OLD.status IN ('scheduled', 'job_in_progress', 'payment_pending'))
  EXECUTE FUNCTION marshmallow_private.resolve_ai_job_alerts();

COMMIT;
