-- =============================================================================
-- AI status hover card: job_start_monitor gains a read-only 'explain' action
-- =============================================================================
-- Purpose (manager request, 2026-12-09): the AI tag on a lead card (next to the
-- status pill and next to the status dropdown) opens a hover card saying why the
-- AI set the lead's current status: from -> to, the customer's / technician's
-- words the AI relied on, and when. Until now the tag had a fixed one-line tooltip.
--
-- Why an action on job_start_monitor rather than a new function: it reuses the
-- same caller check (Admin and Processor only: technician chats are hidden from
-- CS Admin and CS) and scope check (workflow_job_visible_to), and keeps the
-- generated client types unchanged. activity_logs stays Admin-only (RLS unchanged).
--
-- The function body is the one applied by 20261231001900 with two edits only:
--   * 'explain' is accepted as an action;
--   * the read-only 'explain' block (no FOR UPDATE, no writes) returns
--       { lead_id, job_id, status, status_source,
--         move: { at, by, status_from, status_to, message } | null,
--         last_check: { checked_at, decision, reason } | null }.
--     'move' is filled only while the current status was set by AI, from the
--     AI's own activity-log line for that status (details.set_by = 'ai').
--
-- Not changed: status, configure, retry, accept, grants, RLS, data.
-- Idempotent: CREATE OR REPLACE. Needs Postgres 16+ (pg_input_is_valid); the
-- shared project runs 17.6.
--
-- Harness: supabase/tests/170_ai_status_explain.sql
--   (node scripts/test-job-start-db.mjs <pglite dir>).
--
-- Rollback: re-run section 3 (job_start_monitor) of
-- 20261231001900_ai_job_status_resume.sql, which restores the previous body. The
-- CRM then shows the short tooltip only (a failed read is shown as "details
-- unavailable", never as an error on the card).
-- =============================================================================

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
