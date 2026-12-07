-- =============================================================================
-- AI Job in Progress: the customer's confirmation decides
-- =============================================================================
-- Purpose (business decision, 2026-12-07): technicians sometimes say they are
-- going to a job and then do not go, so a technician's word alone must never
-- move a job. The customer's own confirmation (the technician called / came /
-- is working, or "yes" to our team asking that) is what counts.
-- Change to finish_job_start_check only:
--   * customer confirmed (with or without the technician) -> 'confirmed', score 100
--     (moves automatically only in mode 'on'; in 'trial' a person can accept it);
--   * technician only -> 'suggested', score 60 (a person checks and moves it);
--   * problems, guards, evidence time limit and quote checks are unchanged.
-- The saved mode is not changed. No lead rows are updated. Apply after
-- 20261231001300. Harness: supabase/tests/167_ai_job_in_progress_customer_rule.sql
-- (with 165 and 166) via scripts/test-job-start-db.mjs.
-- =============================================================================
BEGIN;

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
    -- Customer rule (2026-12-07): the customer's own confirmation decides (100);
    -- a technician-only confirmation is a suggestion for a person (60).
    score := CASE WHEN customer_ok THEN 100 WHEN tech_ok THEN 60 ELSE 0 END;
    IF r->>'blocked' = 'true' AND NOT block_ok THEN
      outcome := 'needs_review'; score := 0;
      guard := 'AI reported a problem but did not quote the technician''s or customer''s own words. Check the chats.';
    ELSIF block_ok THEN
      outcome := 'blocked'; score := 0;
    ELSIF NOT marshmallow_private.job_start_eligible(l, c.timezone) THEN
      outcome := 'needs_review'; guard := 'Job is no longer eligible (status, schedule or a pending approval changed).';
    ELSIF customer_ok THEN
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
        'message', 'AI moved ' || l.job_id || ' to Job in Progress. Customer said: "' || left(customer_quote, 200) || '".'
          || CASE WHEN tech_ok THEN ' Technician said: "' || left(tech_quote, 200) || '".' ELSE '' END
          || ' Agreed schedule unchanged.')::text);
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

COMMIT;

-- =============================================================================
-- Rollback (manual): set the mode to 'trial' or 'off' first, then re-apply the
-- finish_job_start_check section of 20261231001300_ai_job_in_progress_trial.sql
-- (both sides needed for 'confirmed'). Do not bulk-revert lead statuses.
-- =============================================================================
