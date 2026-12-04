-- =============================================================================
-- AI Job in Progress: Trial mode and evidence time limit
-- =============================================================================
-- Defect (2026-12-04, first live run of 20261231001200): two Scheduled leads were
-- moved to Job in Progress on quotes that were real but were not contact
-- confirmations (a customer's payment question the day before, a customer's
-- first enquiry; a technician line about another job). Both were restored to
-- Scheduled by hand and the check was switched Off.
-- Fix: the worker now ties technician lines to this customer and requires
-- contact wording (job-start.ts); SQL now also requires both quotes to be from
-- the day before the appointment on, and a new mode 'trial' records what the AI
-- would do without changing any lead (a person can accept a suggestion or a
-- trial "both confirmed" result). Fresh installs default to 'trial'. The saved mode is not changed here.
-- No lead rows are updated. Apply after 20261231001200.
-- Harness: supabase/tests/165_ai_job_in_progress.sql + 166_ai_job_in_progress_trial.sql.
-- =============================================================================
BEGIN;

ALTER TABLE marshmallow_private.job_start_config DROP CONSTRAINT IF EXISTS job_start_config_mode_check;
ALTER TABLE marshmallow_private.job_start_config ADD CONSTRAINT job_start_config_mode_check CHECK (mode IN ('off', 'trial', 'on'));
ALTER TABLE marshmallow_private.job_start_config ALTER COLUMN mode SET DEFAULT 'trial';

CREATE OR REPLACE FUNCTION public.finish_job_start_check(p_input jsonb) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE
  l public.leads%rowtype; q marshmallow_private.job_start_queue%rowtype; c marshmallow_private.job_start_config%rowtype;
  r jsonb := coalesce(p_input->'result', '{}'::jsonb);
  decision text := r->>'decision';
  tech_quote text := btrim(coalesce(r->>'tech_quote', ''));
  customer_quote text := btrim(coalesce(r->>'customer_quote', ''));
  block_quote text := btrim(coalesce(r->>'block_quote', ''));
  block_side text := r->>'block_side';
  since timestamptz; evidence_since timestamptz; tech_ok boolean := false; customer_ok boolean := false; block_ok boolean := false;
  score integer := 0; outcome text; guard text; applied boolean := false;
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

  IF decision = 'unavailable' THEN
    outcome := 'unavailable';
  ELSE
    since := marshmallow_private.job_start_window(l);
    -- Contact evidence: only from the day before the appointment on (first
    -- enquiries and early scheduling talk are not contact about the visit).
    evidence_since := greatest(since, ((l.scheduled_date - 1)::timestamp AT TIME ZONE c.timezone));
    tech_ok := marshmallow_private.job_start_quote_ok(l, 'technician', evidence_since, tech_quote);
    customer_ok := marshmallow_private.job_start_quote_ok(l, 'customer', evidence_since, customer_quote);
    IF r->>'blocked' = 'true' THEN
      block_ok := block_side IN ('technician', 'customer') AND marshmallow_private.job_start_quote_ok(l, block_side, since, block_quote);
    END IF;
    score := least(100, CASE WHEN tech_ok THEN 60 ELSE 0 END + CASE WHEN customer_ok THEN 60 ELSE 0 END);
    IF r->>'blocked' = 'true' AND NOT block_ok THEN
      outcome := 'needs_review'; score := 0;
      guard := 'AI reported a problem but did not quote the technician''s or customer''s own words. Check the chats.';
    ELSIF block_ok THEN
      outcome := 'blocked'; score := 0;
    ELSIF NOT marshmallow_private.job_start_eligible(l, c.timezone) THEN
      outcome := 'needs_review'; guard := 'Job is no longer eligible (status, schedule or a pending approval changed).';
    ELSIF tech_ok AND customer_ok THEN
      outcome := 'confirmed';
    ELSIF score >= 60 THEN
      outcome := 'suggested';
    ELSE
      outcome := 'not_yet';
    END IF;
  END IF;

  -- Trial: record what the AI would do, never change the lead.
  IF outcome = 'confirmed' AND c.mode = 'on' THEN
    -- Runtime status transition only (never a migration-time repair). The flag is
    -- transaction-local and cleared straight after, so only this row is stamped.
    PERFORM set_config('marshmallow.status_source', 'ai', true);
    EXECUTE format('UPDATE %I.%I SET status = $1, cs_tag = NULL, last_edited_by_name = $2, last_edited_at = now(), updated_at = now() WHERE id = $3 AND status = $4', 'public', 'leads')
      USING 'job_in_progress', 'AI Job in Progress', l.id, 'scheduled';
    PERFORM set_config('marshmallow.status_source', '', true);
    applied := true;
    INSERT INTO public.activity_logs(user_id, user_name, action, target_type, target_id, details)
      VALUES (NULL, 'AI Job in Progress', 'status_changed', 'lead', l.id::text, jsonb_build_object(
        'target_name', l.job_id, 'job_id', l.job_id, 'customer_name', l.customer_name,
        'status_from', 'scheduled', 'status_to', 'job_in_progress', 'set_by', 'ai',
        'changes', jsonb_build_object('status', jsonb_build_object('before', 'scheduled', 'after', 'job_in_progress')),
        'message', 'AI moved ' || l.job_id || ' to Job in Progress. Technician said: "' || left(tech_quote, 200)
          || '". Customer said: "' || left(customer_quote, 200) || '". Agreed schedule unchanged.')::text);
  END IF;

  UPDATE marshmallow_private.job_start_queue SET lease = NULL, lease_until = NULL, checked_at = now(),
    result = jsonb_build_object('decision', outcome, 'score', score, 'applied', applied, 'mode', c.mode,
      'reason', left(coalesce(guard, r->>'reason', ''), 500),
      'tech_quote', CASE WHEN tech_ok THEN left(tech_quote, 300) END,
      'customer_quote', CASE WHEN customer_ok THEN left(customer_quote, 300) END,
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
      WHERE j.status IN ('scheduled', 'job_in_progress') AND jq.checked_at IS NOT NULL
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
    IF l.status <> 'scheduled' THEN RAISE EXCEPTION 'Job is no longer Scheduled' USING errcode = 'PT409'; END IF;
    UPDATE marshmallow_private.job_start_queue SET generation = generation + 1, state = 'pending', available_at = now(),
      attempts = 0, lease = NULL, lease_until = NULL WHERE lead_id = l.id;
    RETURN jsonb_build_object('saved', true);
  END IF;

  -- accept: a person confirms the AI suggestion (one side confirmed, 60%).
  IF l.status <> 'scheduled' THEN RAISE EXCEPTION 'Job is no longer Scheduled. Refresh.' USING errcode = 'PT409'; END IF;
  IF q.state <> 'checked' OR NOT coalesce(q.result->>'decision' IN ('suggested', 'confirmed') AND NOT coalesce((q.result->>'applied')::boolean, false), false)
    OR q.generation IS DISTINCT FROM (p_input->>'generation')::integer THEN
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

COMMIT;

-- =============================================================================
-- Rollback (manual): set mode to 'off' (or 'on'), then re-apply sections 5 and 6
-- of 20261231001200_ai_job_in_progress.sql and restore the constraint:
--   ALTER TABLE marshmallow_private.job_start_config DROP CONSTRAINT job_start_config_mode_check;
--   ALTER TABLE marshmallow_private.job_start_config ADD CONSTRAINT job_start_config_mode_check CHECK (mode IN ('off', 'on'));
-- =============================================================================
