-- =============================================================================
-- AI Job in Progress for Scheduled leads
-- =============================================================================
-- Purpose: once a job is Scheduled, CS checks with the customer that the
-- technician contacted them, and the Processor checks with the technician that he
-- talked with the customer. Today a person reads both chats and moves the lead to
-- Job in Progress by hand. Business rule (2026-12-04):
--   * technician AND customer both confirm contact  -> AI moves the lead to
--     Job in Progress automatically, marked as done by AI (leads.status_source = 'ai');
--   * only one side confirms (60% rule: each side is worth 60 points, both 100)
--     -> a suggestion that Admin or Processor accepts with one click;
--   * a block (customer says the tech never came / cancel / reschedule / hold,
--     tech cannot reach the customer or declines) -> nothing moves.
-- Only leads in status `scheduled` whose appointment start has passed (within the
-- last 7 days, config timezone), with a valid technician number, and no pending
-- cancellation, payment or quote approval.
--
-- Design: independent of the Processor Board. The worker (Edge Function
-- job-start-monitor) claims jobs, reads the technician's and the customer's stored
-- Quo chats from the claim, asks the AI, and returns verbatim quotes. SQL decides:
-- every quote must exist in the right person's own words (their text, or their
-- lines of a call transcript) in the right chat since the day before the lead was
-- created. AI never sets the score; it is computed here from verified quotes.
--
-- Changes: leads.status_source (+ trigger owning it), private config/queue tables,
-- claim/finish RPCs (service_role), Admin/Processor RPC for status, settings,
-- re-check and accepting a suggestion, and a dispatcher for pg_cron. Not changed:
-- agreed schedule fields, technician, quote, payment, approvals, RLS policies of
-- existing tables. No existing lead rows are updated by this migration.
-- Mode installs ON ('on'); 'off' is the kill switch. Nothing runs until the Edge
-- Function, its secret and the cron (supabase/manual/job_start_monitor_cron.sql)
-- are installed as separate approved steps.
--
-- Apply manually after 20261201000000_ai_schedule_confirmation_calls.sql (reuses
-- marshmallow_private.schedule_phone_key / schedule_event_kind / schedule_dialogue
-- / schedule_ingestion_paused and workflow_role / workflow_job_visible_to).
-- Isolated harness: supabase/tests/165_ai_job_in_progress.sql via
-- scripts/test-job-start-db.mjs. Rollback at the end.
-- =============================================================================
BEGIN;

-- 1. AI status marker ---------------------------------------------------------
ALTER TABLE public.leads ADD COLUMN IF NOT EXISTS status_source text;
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'leads_status_source_check') THEN
    ALTER TABLE public.leads ADD CONSTRAINT leads_status_source_check CHECK (status_source IS NULL OR status_source = 'ai');
  END IF;
END $$;
COMMENT ON COLUMN public.leads.status_source IS
  'ai when the current status was set by the AI Job in Progress check; NULL when set by a person. Maintained by trigger.';

-- Clients cannot set the marker: only a transaction-local flag set inside the
-- SECURITY DEFINER finish function does. Any other status change clears it.
CREATE OR REPLACE FUNCTION marshmallow_private.stamp_status_source() RETURNS trigger
LANGUAGE plpgsql SET search_path='' AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    NEW.status_source := NULL;
  ELSIF NEW.status IS DISTINCT FROM OLD.status THEN
    NEW.status_source := CASE WHEN coalesce(current_setting('marshmallow.status_source', true), '') = 'ai' THEN 'ai' END;
  ELSE
    NEW.status_source := OLD.status_source;
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION marshmallow_private.stamp_status_source() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS leads_stamp_status_source ON public.leads;
CREATE TRIGGER leads_stamp_status_source BEFORE INSERT OR UPDATE ON public.leads
  FOR EACH ROW EXECUTE FUNCTION marshmallow_private.stamp_status_source();

-- 2. Config and queue (private) ----------------------------------------------
CREATE TABLE IF NOT EXISTS marshmallow_private.job_start_config (
  id boolean PRIMARY KEY DEFAULT true CHECK (id),
  mode text NOT NULL DEFAULT 'on' CHECK (mode IN ('off', 'on')),
  timezone text NOT NULL DEFAULT 'America/New_York',
  changed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  cooldown_until timestamptz,
  usage_date date,
  daily_checks integer NOT NULL DEFAULT 0
);
INSERT INTO marshmallow_private.job_start_config(id) VALUES (true) ON CONFLICT DO NOTHING;

CREATE TABLE IF NOT EXISTS marshmallow_private.job_start_queue (
  lead_id uuid PRIMARY KEY REFERENCES public.leads(id) ON DELETE CASCADE,
  generation integer NOT NULL DEFAULT 1,
  state text NOT NULL DEFAULT 'pending' CHECK (state IN ('pending', 'running', 'checked')),
  available_at timestamptz NOT NULL DEFAULT now(),
  lease uuid, lease_until timestamptz,
  attempts integer NOT NULL DEFAULT 0,
  -- Latest message time of the job's chats when last claimed: newer activity re-queues.
  seen_event_at timestamptz,
  checked_at timestamptz,
  result jsonb
);
CREATE INDEX IF NOT EXISTS job_start_queue_due_idx ON marshmallow_private.job_start_queue (state, available_at);
ALTER TABLE marshmallow_private.job_start_config ENABLE ROW LEVEL SECURITY;
ALTER TABLE marshmallow_private.job_start_queue ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON marshmallow_private.job_start_config, marshmallow_private.job_start_queue FROM PUBLIC, anon, authenticated;

-- 3. Matching and eligibility -------------------------------------------------
-- The job's chats: the technician's (his number) and the customer's (linked to
-- the lead, or the customer's number when not linked to another lead). party_key
-- is the other person's phone key, used to attribute call-transcript lines.
CREATE OR REPLACE FUNCTION marshmallow_private.job_start_conversations(l public.leads)
RETURNS TABLE(id uuid, side text, party_key text, last_message_time timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
  WITH k AS (
    SELECT marshmallow_private.schedule_phone_key(l.tech_number) AS tech,
           marshmallow_private.schedule_phone_key(l.customer_phone) AS cust
  )
  SELECT c.id, 'technician', k.tech, c.last_message_time
  FROM k JOIN public.quo_conversations c ON c.customer_number = '+1' || k.tech
  WHERE k.tech IS NOT NULL AND k.tech IS DISTINCT FROM k.cust
  UNION ALL
  SELECT c.id, 'customer', marshmallow_private.schedule_phone_key(c.customer_number), c.last_message_time
  FROM k JOIN public.quo_conversations c
    ON c.linked_lead_id = l.id OR (c.linked_lead_id IS NULL AND k.cust IS NOT NULL AND c.customer_number = '+1' || k.cust)
  WHERE marshmallow_private.schedule_phone_key(c.customer_number) IS DISTINCT FROM k.tech;
$$;
REVOKE ALL ON FUNCTION marshmallow_private.job_start_conversations(public.leads) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION marshmallow_private.job_start_window(l public.leads) RETURNS timestamptz
LANGUAGE sql STABLE SET search_path='' AS $$
  SELECT coalesce(l.created_at, now()) - interval '1 day';
$$;
REVOKE ALL ON FUNCTION marshmallow_private.job_start_window(public.leads) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION marshmallow_private.job_start_eligible(l public.leads, p_tz text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
  SELECT coalesce(l.status = 'scheduled'
    AND marshmallow_private.schedule_phone_key(l.tech_number) IS NOT NULL
    AND marshmallow_private.schedule_phone_key(l.tech_number) IS DISTINCT FROM marshmallow_private.schedule_phone_key(l.customer_phone)
    AND l.scheduled_date IS NOT NULL
    AND ((l.scheduled_date + coalesce(l.scheduled_time_start, time '00:00')) AT TIME ZONE p_tz) <= now()
    AND l.scheduled_date >= (now() AT TIME ZONE p_tz)::date - 7
    AND NOT EXISTS (SELECT 1 FROM public.lead_cancellation_requests WHERE lead_id = l.id AND status = 'pending')
    AND NOT EXISTS (SELECT 1 FROM public.lead_payment_requests WHERE lead_id = l.id AND status = 'pending')
    AND NOT EXISTS (SELECT 1 FROM public.lead_quote_approval_requests WHERE lead_id = l.id AND status = 'pending'), false);
$$;
REVOKE ALL ON FUNCTION marshmallow_private.job_start_eligible(public.leads, text) FROM PUBLIC, anon, authenticated;

-- True when p_quote is the other person's own words in a chat of p_side since
-- p_since: their text, or their line of a stored call transcript. Our team's
-- words, call summaries and unattributed lines never count.
CREATE OR REPLACE FUNCTION marshmallow_private.job_start_quote_ok(l public.leads, p_side text, p_since timestamptz, p_quote text)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
  SELECT length(btrim(coalesce(p_quote, ''))) >= 2 AND p_side IN ('technician', 'customer') AND (
    EXISTS (
      SELECT 1 FROM marshmallow_private.job_start_conversations(l) v
      JOIN public.quo_messages m ON m.conversation_id = v.id
      WHERE v.side = p_side AND m.message_time >= p_since
        AND marshmallow_private.schedule_event_kind(m.quo_message_id) = 'text'
        AND m.sender = 'customer' AND lower(coalesce(m.direction, '')) IN ('inbound', 'incoming')
        AND position(btrim(p_quote) IN m.text) > 0)
    OR EXISTS (
      SELECT 1 FROM marshmallow_private.job_start_conversations(l) v
      JOIN public.quo_messages m ON m.conversation_id = v.id
      CROSS JOIN LATERAL jsonb_array_elements(marshmallow_private.schedule_dialogue(m.raw_payload, ARRAY[v.party_key])) seg
      WHERE v.side = p_side AND v.party_key IS NOT NULL AND m.message_time >= p_since
        AND marshmallow_private.schedule_event_kind(m.quo_message_id) = 'call_transcript'
        AND seg->>'speaker' = 'customer' AND position(btrim(p_quote) IN seg->>'content') > 0));
$$;
REVOKE ALL ON FUNCTION marshmallow_private.job_start_quote_ok(public.leads, text, timestamptz, text) FROM PUBLIC, anon, authenticated;

-- The last 80 events of one side's chats since the window start, oldest first.
-- In both chats sender 'customer' is the other person (technician or customer).
CREATE OR REPLACE FUNCTION marshmallow_private.job_start_messages(l public.leads, p_side text) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
  SELECT coalesce(jsonb_agg(jsonb_build_object('id', m.id, 'kind', m.kind, 'sender', m.sender, 'direction', m.direction,
      'text', left(m.text, 600), 'message_time', m.message_time, 'quo_message_id', m.quo_message_id,
      'dialogue', CASE WHEN m.kind = 'call_transcript' THEN (
        SELECT coalesce(jsonb_agg(jsonb_build_object('speaker', s.seg->>'speaker', 'content', left(s.seg->>'content', 300)) ORDER BY s.n), '[]'::jsonb)
        FROM (SELECT seg, n FROM jsonb_array_elements(marshmallow_private.schedule_dialogue(m.raw_payload, ARRAY[m.party_key]))
                WITH ORDINALITY AS t(seg, n)
              WHERE seg->>'speaker' <> 'unknown' ORDER BY n DESC LIMIT 60) s) END) ORDER BY m.message_time, m.id), '[]'::jsonb)
  FROM (
    SELECT x.*, v.party_key, marshmallow_private.schedule_event_kind(x.quo_message_id) AS kind
    FROM marshmallow_private.job_start_conversations(l) v
    JOIN public.quo_messages x ON x.conversation_id = v.id
    WHERE v.side = p_side AND x.message_time >= marshmallow_private.job_start_window(l)
      AND (btrim(coalesce(x.text, '')) <> '' OR marshmallow_private.schedule_event_kind(x.quo_message_id) = 'call_transcript')
    ORDER BY x.message_time DESC NULLS LAST, x.id DESC LIMIT 80) m;
$$;
REVOKE ALL ON FUNCTION marshmallow_private.job_start_messages(public.leads, text) FROM PUBLIC, anon, authenticated;

-- Queue every eligible job once its start has passed, and again when its chats
-- have newer activity than the last claim. Running jobs are never touched.
CREATE OR REPLACE FUNCTION marshmallow_private.job_start_refresh_queue(p_tz text) RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path='' AS $$
  INSERT INTO marshmallow_private.job_start_queue AS q (lead_id, seen_event_at)
  SELECT l.id, (SELECT max(v.last_message_time) FROM marshmallow_private.job_start_conversations(l) v)
  FROM public.leads l
  WHERE l.status = 'scheduled' AND marshmallow_private.job_start_eligible(l, p_tz)
  ON CONFLICT (lead_id) DO UPDATE SET generation = q.generation + 1, state = 'pending', available_at = now(),
    attempts = 0, lease = NULL, lease_until = NULL
  WHERE q.state = 'checked' AND EXCLUDED.seen_event_at IS NOT NULL
    AND (q.seen_event_at IS NULL OR EXCLUDED.seen_event_at > q.seen_event_at);
$$;
REVOKE ALL ON FUNCTION marshmallow_private.job_start_refresh_queue(text) FROM PUBLIC, anon, authenticated;

-- 4. Claim (worker only) -------------------------------------------------------
CREATE OR REPLACE FUNCTION public.claim_job_start_checks() RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE c marshmallow_private.job_start_config%rowtype; output jsonb;
BEGIN
  SELECT * INTO c FROM marshmallow_private.job_start_config WHERE id FOR UPDATE;
  IF c.mode = 'off' OR marshmallow_private.schedule_ingestion_paused() OR c.cooldown_until > now()
    OR (c.usage_date = current_date AND c.daily_checks >= 300) THEN
    RETURN jsonb_build_object('mode', c.mode, 'rows', '[]'::jsonb);
  END IF;
  PERFORM marshmallow_private.job_start_refresh_queue(c.timezone);
  WITH candidates AS (
    SELECT q.lead_id FROM marshmallow_private.job_start_queue q JOIN public.leads l ON l.id = q.lead_id
    WHERE q.available_at <= now() AND (q.state = 'pending' OR (q.state = 'running' AND q.lease_until < now()))
      AND marshmallow_private.job_start_eligible(l, c.timezone)
    ORDER BY q.available_at, q.lead_id
    LIMIT least(5, 300 - CASE WHEN c.usage_date = current_date THEN c.daily_checks ELSE 0 END)
    FOR UPDATE OF q SKIP LOCKED
  ), claimed AS (
    UPDATE marshmallow_private.job_start_queue q SET state = 'running', lease = gen_random_uuid(),
      lease_until = now() + interval '2 minutes', attempts = q.attempts + 1,
      seen_event_at = (SELECT max(v.last_message_time) FROM public.leads l2, marshmallow_private.job_start_conversations(l2) v WHERE l2.id = q.lead_id)
    FROM candidates x WHERE q.lead_id = x.lead_id RETURNING q.*
  )
  SELECT jsonb_build_object('mode', c.mode, 'config_changed_at', c.changed_at,
    'rows', coalesce(jsonb_agg(jsonb_build_object(
      'lead_id', q.lead_id, 'lease', q.lease, 'generation', q.generation, 'attempts', q.attempts,
      'job_id', l.job_id, 'customer_name', l.customer_name, 'address', l.address, 'service_type', l.service_type,
      'tech_name', l.tech_name, 'scheduled_date', l.scheduled_date, 'scheduled_time_start', l.scheduled_time_start,
      'scheduled_time_end', l.scheduled_time_end, 'window_start', marshmallow_private.job_start_window(l),
      -- Other recent jobs of the same technician, so the AI can ignore them.
      'other_jobs', coalesce((SELECT jsonb_agg(jsonb_build_object('job_id', o.job_id, 'customer_name', o.customer_name))
        FROM (SELECT o.job_id, o.customer_name FROM public.leads o
              WHERE o.id <> l.id AND o.created_at >= now() - interval '30 days'
                AND marshmallow_private.schedule_phone_key(o.tech_number) = marshmallow_private.schedule_phone_key(l.tech_number)
              ORDER BY o.created_at DESC LIMIT 20) o), '[]'::jsonb),
      'tech_messages', marshmallow_private.job_start_messages(l, 'technician'),
      'customer_messages', marshmallow_private.job_start_messages(l, 'customer'))), '[]'::jsonb))
  INTO output
  FROM claimed q JOIN public.leads l ON l.id = q.lead_id;
  UPDATE marshmallow_private.job_start_config SET usage_date = current_date,
    daily_checks = CASE WHEN usage_date = current_date THEN daily_checks ELSE 0 END + jsonb_array_length(output->'rows') WHERE id;
  RETURN output;
END $$;
REVOKE ALL ON FUNCTION public.claim_job_start_checks() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_job_start_checks() TO service_role;

-- 5. Finish (worker only): SQL is the authority ------------------------------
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
  since timestamptz; tech_ok boolean := false; customer_ok boolean := false; block_ok boolean := false;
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
    tech_ok := marshmallow_private.job_start_quote_ok(l, 'technician', since, tech_quote);
    customer_ok := marshmallow_private.job_start_quote_ok(l, 'customer', since, customer_quote);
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

  IF outcome = 'confirmed' THEN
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
    result = jsonb_build_object('decision', outcome, 'score', score, 'applied', applied,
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

-- 6. Admin / Processor: status, settings, re-check, accept a suggestion -------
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
    IF p_input->>'mode' IS NULL OR p_input->>'mode' NOT IN ('off', 'on') THEN RAISE EXCEPTION 'Choose Off or On' USING errcode = '22023'; END IF;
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
  IF q.state <> 'checked' OR q.result->>'decision' IS DISTINCT FROM 'suggested'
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

-- 7. Dispatcher: call the worker only when a job is due ----------------------
CREATE OR REPLACE FUNCTION marshmallow_private.dispatch_job_start_monitor() RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE c marshmallow_private.job_start_config%rowtype; base_url text; token text;
BEGIN
  SELECT * INTO c FROM marshmallow_private.job_start_config WHERE id;
  IF c.mode = 'off' OR marshmallow_private.schedule_ingestion_paused() OR c.cooldown_until > now()
    OR (c.usage_date = current_date AND c.daily_checks >= 300) THEN RETURN; END IF;
  PERFORM marshmallow_private.job_start_refresh_queue(c.timezone);
  IF NOT EXISTS (SELECT 1 FROM marshmallow_private.job_start_queue q WHERE q.available_at <= now()
    AND (q.state = 'pending' OR (q.state = 'running' AND q.lease_until < now()))) THEN RETURN; END IF;
  SELECT decrypted_secret INTO base_url FROM vault.decrypted_secrets WHERE name = 'schedule_monitor_project_url' LIMIT 1;
  SELECT decrypted_secret INTO token FROM vault.decrypted_secrets WHERE name = 'job_start_monitor_cron_secret' LIMIT 1;
  IF base_url IS NULL OR token IS NULL THEN RAISE EXCEPTION 'Job start dispatcher secrets are not configured'; END IF;
  PERFORM net.http_post(url := rtrim(base_url, '/') || '/functions/v1/job-start-monitor',
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-cron-secret', token), body := '{}'::jsonb,
    timeout_milliseconds := 90000);
END $$;
REVOKE ALL ON FUNCTION marshmallow_private.dispatch_job_start_monitor() FROM PUBLIC, anon, authenticated, service_role;

COMMIT;

-- =============================================================================
-- Rollback (manual, reviewed):
--   1. Turn the check Off in Notifications > AI Job in Progress (audited), then
--      SELECT cron.unschedule(jobid) FROM cron.job WHERE jobname = 'job-start-monitor';
--   2. DROP FUNCTION IF EXISTS marshmallow_private.dispatch_job_start_monitor(),
--        public.job_start_monitor(jsonb), public.finish_job_start_check(jsonb),
--        public.claim_job_start_checks(), marshmallow_private.job_start_refresh_queue(text),
--        marshmallow_private.job_start_messages(public.leads, text),
--        marshmallow_private.job_start_quote_ok(public.leads, text, timestamptz, text),
--        marshmallow_private.job_start_eligible(public.leads, text),
--        marshmallow_private.job_start_window(public.leads),
--        marshmallow_private.job_start_conversations(public.leads);
--      DROP TABLE IF EXISTS marshmallow_private.job_start_queue, marshmallow_private.job_start_config;
--   3. DROP TRIGGER IF EXISTS leads_stamp_status_source ON public.leads;
--      DROP FUNCTION IF EXISTS marshmallow_private.stamp_status_source();
--      Optionally ALTER TABLE public.leads DROP COLUMN status_source (loses the
--      "set by AI" marker only; the CRM drops the optional column automatically).
--   Do not bulk-revert statuses: review any AI-set Job in Progress individually
--   under normal permissions. Agreed schedules were never changed.
-- =============================================================================
