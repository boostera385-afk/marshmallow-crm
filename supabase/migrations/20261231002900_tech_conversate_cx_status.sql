-- =============================================================================
-- Migration : 20261231002900_tech_conversate_cx_status.sql
-- Purpose   : New lead status "Tech Conversate Cx" between Scheduled and Job in
--             Progress; AI Job in Progress rules split into "contact" and "work
--             started"; Admin chooses which Processors approve AI moves.
--
-- DEFECT / REQUEST (manager, 2026-12-19):
--   * The AI moved a Scheduled job to Job in Progress as soon as the customer said
--     the technician called. A call is not work: many such jobs never started
--     (rain, a death in the family, another emergency), so Job in Progress was
--     wrong for them.
--   * The office wants a status for "the technician and the customer have talked"
--     (Tech Conversate Cx), and Job in Progress only when the work has started
--     (technician arrived / on site / working).
--   * Processors must get the same AI approvals as Admins (Tech Conversate Cx, Job
--     in Progress, Payment Pending); Admin switches each Processor on or off.
--   (An "emergency / job delayed" flag was proposed and dropped on 2026-12-19: a
--    reported problem still moves nothing and sends no alert, as before.)
--
-- WHAT
--   1. leads.status is plain text (no enum / check): the new value
--      'tech_conversate_cx' needs no schema change. Lead RLS is exclusion-based,
--      so Admin, Processor, CS Admin and owning CS see it like Scheduled; OPR and
--      OPR Admin keep only Urgent Job (unchanged). copilot_visible_statuses lists it.
--   2. job_start_config.auto_tech_conversate (default true, used in mode On only).
--   3. ai_job_approvers(): the chosen Admins (none chosen = every Admin) PLUS the
--      Processors switched on. Once only (approvers_processors_seeded_at), every
--      current Processor is switched on; Admin turns each off or on afterwards.
--   4. Eligibility / queue: Scheduled and Tech Conversate Cx (7 days after the
--      appointment) and Job in Progress (14 days) are checked.
--   5. job_start_started_wording(text): "arrived", "I'm here", "on site", "he is
--      here", "started", "working on it"... with negations, delays and plans
--      vetoing (kept equal to isStartedWording in _shared/job-start.ts, test).
--   6. finish_job_start_check decides (SQL stays the authority):
--        completed (technician says done)           -> Payment Pending
--        started  (verified "arrived / working")   -> Job in Progress
--        conversation (technician AND customer both confirm contact)
--                                                   -> Tech Conversate Cx
--        suggested (only one side confirms)        -> approval alert only
--        blocked (verified problem)                -> nothing moves (unchanged)
--      Mode On moves only the rules ticked automatic; otherwise the AI approvers
--      get an approval alert. Trial moves nothing. Order is kept: a Job in Progress
--      lead is only checked for a completion; a Tech Conversate Cx lead for work
--      started or a completion.
--   7. New alert kinds: ai_conversate_suggestion (approve Tech Conversate Cx),
--      ai_tech_conversate (AI moved it);
--      ai_job_suggestion now means "approve Job in Progress (work started)".
--      All close themselves when the lead leaves the statuses they apply to.
--   8. job_start_monitor: status / retry / accept / reject / scorecard know the new
--      status and decisions; configure takes autoTechConversate; explain knows the
--      'AI Tech Conversate Cx' log line. Accept targets: suggestion / conversation
--      -> Tech Conversate Cx (from Scheduled); started -> Job in Progress (from
--      Scheduled or Tech Conversate Cx); completed -> Payment Pending.
--   9. Check log: started_quote / started_quote_at / started_side.
--
-- NOT CHANGED: Paid / Partial Paid / Cancelled are never set by AI; the agreed
--   schedule is never written; urgent / payment / cancellation / quote approval
--   gates; mode (Off / Trial / On stays as set); lead RLS and grants. No
--   UPDATE public.leads in this migration. Idempotent (IF NOT EXISTS, CREATE OR
--   REPLACE, DROP TRIGGER IF EXISTS).
--
-- APPLY (each step separately approved): supabase migration list, then this file;
--   then deploy Edge Functions job-start-monitor (rules version 3) and
--   processor-board-daily; then merge the CRM. Old worker + new SQL: no
--   started/both-sides claims arrive, so only completions and suggestions happen
--   (nothing wrong is moved). New worker + old SQL: extra fields are ignored.
-- HARNESS: supabase/tests/174_tech_conversate_cx.sql
--   (node scripts/test-job-start-db.mjs <pglite dir>, isolated, never production).
-- ROLLBACK: re-run sections 1 (verdict), 6 (judge), 9 (finish) and 10 (monitor) of
--   20261231002800, section 2 (ai_job_approvers, close_ai_job_alerts_of_non_approvers)
--   of 20261231002500, job_start_eligible / job_start_refresh_queue of 20261231001900,
--   section 4 (resolve_ai_job_alerts + trigger) of 20261231002300 and
--   copilot_visible_statuses of 20261013045711; then
--   DROP FUNCTION IF EXISTS marshmallow_private.job_start_started_wording(text);
--   ALTER TABLE marshmallow_private.job_start_config DROP COLUMN IF EXISTS auto_tech_conversate;
--   (approver_ids keeps the switched-on Processors; under the 002500 rule a list
--   with Processors and no Admin means those Processors only: remove them first
--   with the panel, or UPDATE job_start_config SET approver_ids = '{}' WHERE id;)
--   (the check-log columns can stay). Leads already in 'tech_conversate_cx' must be
--   moved by a person (reviewed plan) before the CRM stops showing the status.
-- =============================================================================

BEGIN;

-- 1. Configuration and check log ------------------------------------------------
ALTER TABLE marshmallow_private.job_start_config
  ADD COLUMN IF NOT EXISTS auto_tech_conversate boolean NOT NULL DEFAULT true;
ALTER TABLE marshmallow_private.job_start_check_log
  ADD COLUMN IF NOT EXISTS started_quote text,
  ADD COLUMN IF NOT EXISTS started_quote_at timestamptz,
  ADD COLUMN IF NOT EXISTS started_side text;

-- 2. Approvers: the chosen Admins (none = every Admin) and the Processors switched on
ALTER TABLE marshmallow_private.job_start_config
  ADD COLUMN IF NOT EXISTS approvers_processors_seeded_at timestamptz;
CREATE OR REPLACE FUNCTION marshmallow_private.ai_job_chosen_admins(p_ids uuid[]) RETURNS uuid[]
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT coalesce(array_agg(DISTINCT ur.user_id), '{}'::uuid[]) FROM public.user_roles ur
  WHERE ur.user_id = ANY (coalesce(p_ids, '{}'::uuid[])) AND ur.role::text = 'admin';
$$;
REVOKE ALL ON FUNCTION marshmallow_private.ai_job_chosen_admins(uuid[]) FROM PUBLIC, anon, authenticated;
CREATE OR REPLACE FUNCTION marshmallow_private.ai_job_approvers() RETURNS uuid[]
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT ARRAY(SELECT DISTINCT u FROM unnest(
    (CASE WHEN cardinality(marshmallow_private.ai_job_chosen_admins(ids)) > 0 THEN marshmallow_private.ai_job_chosen_admins(ids)
          ELSE marshmallow_private.users_with_roles(ARRAY['admin']) END)
    || ARRAY(SELECT ur.user_id FROM public.user_roles ur WHERE ur.user_id = ANY (ids) AND ur.role::text = 'processor')) u WHERE u IS NOT NULL)
  FROM (SELECT coalesce((SELECT c.approver_ids FROM marshmallow_private.job_start_config c WHERE c.id), '{}'::uuid[]) AS ids) x;
$$;
-- Once: switch every current Processor on (the manager's request). Re-running the
-- migration never switches back on a Processor the Admin turned off.
UPDATE marshmallow_private.job_start_config c
  SET approver_ids = ARRAY(SELECT DISTINCT u FROM unnest(c.approver_ids || marshmallow_private.users_with_roles(ARRAY['processor'])) u WHERE u IS NOT NULL),
      approvers_processors_seeded_at = now()
  WHERE c.id AND c.approvers_processors_seeded_at IS NULL;
REVOKE ALL ON FUNCTION marshmallow_private.ai_job_approvers() FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION marshmallow_private.close_ai_job_alerts_of_non_approvers() RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE n integer;
BEGIN
  UPDATE public.notifications SET read = true, resolved_at = now()
  WHERE read = false AND kind IN ('ai_job_suggestion', 'ai_payment_suggestion', 'ai_payment_pending',
      'ai_conversate_suggestion', 'ai_tech_conversate')
    AND NOT user_id = ANY (marshmallow_private.ai_job_approvers());
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END $$;
REVOKE ALL ON FUNCTION marshmallow_private.close_ai_job_alerts_of_non_approvers() FROM PUBLIC, anon, authenticated;

-- 3. Which jobs are checked -------------------------------------------------------
CREATE OR REPLACE FUNCTION marshmallow_private.job_start_eligible(l public.leads, p_tz text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
  SELECT coalesce(l.status IN ('scheduled', 'tech_conversate_cx', 'job_in_progress')
    AND marshmallow_private.schedule_phone_key(l.tech_number) IS NOT NULL
    AND marshmallow_private.schedule_phone_key(l.tech_number) IS DISTINCT FROM marshmallow_private.schedule_phone_key(l.customer_phone)
    AND l.scheduled_date IS NOT NULL
    AND ((l.scheduled_date + coalesce(l.scheduled_time_start, time '00:00')) AT TIME ZONE p_tz) <= now()
    AND l.scheduled_date >= (now() AT TIME ZONE p_tz)::date - CASE WHEN l.status = 'job_in_progress' THEN 14 ELSE 7 END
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
  WHERE l.status IN ('scheduled', 'tech_conversate_cx', 'job_in_progress') AND marshmallow_private.job_start_eligible(l, p_tz)
  ON CONFLICT (lead_id) DO UPDATE SET generation = q.generation + 1, state = 'pending', available_at = now(),
    attempts = 0, lease = NULL, lease_until = NULL
  WHERE q.state = 'checked' AND EXCLUDED.seen_event_at IS NOT NULL
    AND (q.seen_event_at IS NULL OR EXCLUDED.seen_event_at > q.seen_event_at);
$$;
REVOKE ALL ON FUNCTION marshmallow_private.job_start_refresh_queue(text) FROM PUBLIC, anon, authenticated;

-- 4. "Work started" wording (kept equal to isStartedWording in _shared/job-start.ts)
-- The whole message is vetoed by a negation or a delay ("not here yet", "rain",
-- "postpone", "emergency"). Plans, conditions and questions veto only the sentence
-- that says it ("I'm here. Will send pics later" counts).
CREATE OR REPLACE FUNCTION marshmallow_private.job_start_started_wording(p_text text) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path='' AS $$
  SELECT coalesce(
    -- global-not
    p_text !~* '\m(not|never|haven''?t|hasn''?t|didn''?t|couldn''?t|can''?t|cannot|won''?t|wasn''?t|isn''?t|aren''?t|weren''?t|yet|tomorrow|cancel\w*|postpon\w*|reschedul\w*|rain\w*|storm\w*|snow\w*|weather|emergenc\w*|hospital\w*|funeral|passed away|died|sick|accident|broke down|stuck)\M'
    AND EXISTS (
      SELECT 1 FROM regexp_split_to_table(regexp_replace(p_text, '([.!?])\s+', E'\\1\n', 'g'), '\n+') AS s(part)
      WHERE
        -- started
        s.part ~* '\m(arrived|i''?m here|i am here|we''?re here|we are here|i''?m there|i am there|on ?site|at the (job|site|house|home|property|location|address)|reached (the )?(house|home|site|location|property|job|address|there)|got here|got there|started|starting (now|the job|the work|work)|began|begun|working on (it|the job|the house|the unit)|(he|she|they|tech\w*|the (guy|guys|tech\w*|worker|workers|crew|team|installer))(''s|''re| is| are| was| were| has| have)? (just |already |now )?(here|there|arrived|came|showed up|working|started))\M'
        AND position('?' IN s.part) = 0
        -- sentence-not
        AND s.part !~* '\m(will|i''ll|we''ll|he''ll|she''ll|they''ll|going to|gonna|plan to|soon|when|once|if|after|before|later|almost)\M'), false);
$$;
REVOKE ALL ON FUNCTION marshmallow_private.job_start_started_wording(text) FROM PUBLIC, anon, authenticated;

-- 5. Was the AI right? -----------------------------------------------------------
CREATE OR REPLACE FUNCTION marshmallow_private.job_start_verdict(p_decision text, p_status_at_check text, p_review text, p_outcome text)
RETURNS text LANGUAGE sql IMMUTABLE SET search_path='' AS $$
  SELECT CASE
    WHEN p_decision IS NULL OR p_decision IN ('unavailable', 'needs_review') THEN 'not_scored'
    WHEN p_review = 'rejected' THEN 'wrong'
    WHEN p_review = 'accepted' THEN 'right'
    WHEN p_outcome IS NULL THEN 'open'
    WHEN p_decision = 'completed' THEN
      CASE WHEN p_outcome IN ('payment_pending', 'payment_requested', 'job_done', 'paid', 'partial_paid') THEN 'right' ELSE 'wrong' END
    -- 'started' (20261231002900) and the old 'confirmed' both meant Job in Progress.
    WHEN p_decision IN ('started', 'confirmed') THEN
      CASE WHEN p_outcome IN ('job_in_progress', 'payment_pending', 'payment_requested', 'job_done', 'paid', 'partial_paid') THEN 'right' ELSE 'wrong' END
    WHEN p_decision IN ('conversation', 'suggested') THEN
      CASE WHEN p_outcome IN ('tech_conversate_cx', 'job_in_progress', 'payment_pending', 'payment_requested', 'job_done', 'paid', 'partial_paid') THEN 'right' ELSE 'wrong' END
    WHEN p_decision = 'blocked' THEN
      CASE WHEN p_outcome IN ('job_in_progress', 'payment_pending', 'payment_requested', 'job_done', 'paid', 'partial_paid') THEN 'wrong' ELSE 'right' END
    WHEN p_decision = 'not_yet' THEN
      CASE WHEN p_status_at_check = 'scheduled' AND p_outcome IN ('tech_conversate_cx', 'job_in_progress', 'payment_pending', 'payment_requested', 'job_done', 'paid', 'partial_paid') THEN 'missed'
           WHEN p_status_at_check = 'tech_conversate_cx' AND p_outcome IN ('job_in_progress', 'payment_pending', 'payment_requested', 'job_done', 'paid', 'partial_paid') THEN 'missed'
           WHEN p_status_at_check = 'job_in_progress' AND p_outcome IN ('payment_pending', 'payment_requested', 'job_done', 'paid', 'partial_paid') THEN 'missed'
           ELSE 'right' END
    ELSE 'not_scored' END;
$$;
REVOKE ALL ON FUNCTION marshmallow_private.job_start_verdict(text, text, text, text) FROM PUBLIC, anon, authenticated;

-- 6. Outcome of the latest check; superseded results ------------------------------
CREATE OR REPLACE FUNCTION marshmallow_private.job_start_judge() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
BEGIN
  -- The AI's own move is not a judgement of the AI.
  IF NEW.status_source IS NOT DISTINCT FROM 'ai' THEN RETURN NULL; END IF;
  BEGIN
    UPDATE marshmallow_private.job_start_check_log g
       SET outcome_status = NEW.status::text,
           outcome_source = CASE WHEN auth.uid() IS NULL THEN 'system' ELSE 'human' END,
           outcome_at = clock_timestamp()
     WHERE g.id = (SELECT x.id FROM marshmallow_private.job_start_check_log x WHERE x.lead_id = NEW.id
                   ORDER BY x.checked_at DESC, x.id DESC LIMIT 1)
       AND g.outcome_status IS NULL AND g.checked_at >= clock_timestamp() - interval '7 days';
    IF NEW.status::text NOT IN ('scheduled', 'tech_conversate_cx', 'job_in_progress') THEN
      UPDATE marshmallow_private.job_start_queue
         SET result = result || jsonb_build_object('superseded_at', clock_timestamp(), 'superseded_by_status', NEW.status::text)
       WHERE lead_id = NEW.id AND result IS NOT NULL AND NOT result ? 'superseded_at';
    END IF;
  EXCEPTION WHEN others THEN
    -- Measuring the AI must never stop a status change.
    RAISE WARNING 'job start outcome not recorded: %', SQLERRM;
  END;
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION marshmallow_private.job_start_judge() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS leads_job_start_judge ON public.leads;
CREATE TRIGGER leads_job_start_judge AFTER UPDATE OF status ON public.leads
  FOR EACH ROW WHEN (OLD.status IS DISTINCT FROM NEW.status)
  EXECUTE FUNCTION marshmallow_private.job_start_judge();

-- 7. AI alerts close themselves when the lead leaves the statuses they apply to ---
CREATE OR REPLACE FUNCTION marshmallow_private.resolve_ai_job_alerts() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE kinds text[] := '{}'::text[];
BEGIN
  IF NEW.status IS DISTINCT FROM 'scheduled' THEN kinds := kinds || 'ai_conversate_suggestion'::text; END IF;
  IF NEW.status NOT IN ('scheduled', 'tech_conversate_cx') THEN kinds := kinds || 'ai_job_suggestion'::text; END IF;
  IF NEW.status NOT IN ('scheduled', 'tech_conversate_cx', 'job_in_progress') THEN
    kinds := kinds || 'ai_payment_suggestion'::text; END IF;
  IF NEW.status IS DISTINCT FROM 'tech_conversate_cx' THEN kinds := kinds || 'ai_tech_conversate'::text; END IF;
  IF NEW.status IS DISTINCT FROM 'payment_pending' THEN kinds := kinds || 'ai_payment_pending'::text; END IF;
  IF cardinality(kinds) > 0 THEN PERFORM marshmallow_private.resolve_lead_alerts(NEW.id, kinds); END IF;
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION marshmallow_private.resolve_ai_job_alerts() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS leads_resolve_ai_job_alerts ON public.leads;
CREATE TRIGGER leads_resolve_ai_job_alerts AFTER UPDATE OF status ON public.leads
  FOR EACH ROW WHEN (OLD.status IS DISTINCT FROM NEW.status
    AND OLD.status IN ('scheduled', 'tech_conversate_cx', 'job_in_progress', 'payment_pending'))
  EXECUTE FUNCTION marshmallow_private.resolve_ai_job_alerts();

-- 8. Shared technician quotes: the started quote counts too ----------------------
CREATE OR REPLACE FUNCTION marshmallow_private.job_start_quote_shared(p_lead uuid, p_quote text, p_at timestamptz)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
  SELECT p_at IS NOT NULL AND EXISTS (
    SELECT 1 FROM marshmallow_private.job_start_check_log g
    WHERE g.lead_id <> p_lead AND g.checked_at >= now() - interval '14 days'
      AND ((g.tech_quote = left(btrim(p_quote), 300) AND g.tech_quote_at = p_at)
        OR (g.completed_quote = left(btrim(p_quote), 300) AND g.completed_quote_at = p_at)
        OR (g.started_side = 'technician' AND g.started_quote = left(btrim(p_quote), 300) AND g.started_quote_at = p_at)
        OR (g.block_side = 'technician' AND g.block_quote = left(btrim(p_quote), 300) AND g.block_quote_at = p_at)));
$$;
REVOKE ALL ON FUNCTION marshmallow_private.job_start_quote_shared(uuid, text, timestamptz) FROM PUBLIC, anon, authenticated;

-- 9. Finish (worker only): SQL is the authority ---------------------------------
CREATE OR REPLACE FUNCTION public.finish_job_start_check(p_input jsonb) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE
  l public.leads%rowtype; q marshmallow_private.job_start_queue%rowtype; c marshmallow_private.job_start_config%rowtype;
  r jsonb := coalesce(p_input->'result', '{}'::jsonb);
  decision text := r->>'decision';
  tech_quote text := btrim(coalesce(r->>'tech_quote', ''));
  customer_quote text := btrim(coalesce(r->>'customer_quote', ''));
  completed_quote text := btrim(coalesce(r->>'completed_quote', ''));
  started_quote text := btrim(coalesce(r->>'started_quote', ''));
  started_side text := CASE WHEN r->>'started_side' IN ('technician', 'customer') THEN r->>'started_side' END;
  block_quote text := btrim(coalesce(r->>'block_quote', ''));
  block_side text := r->>'block_side';
  since timestamptz; evidence_since timestamptz; customer_since timestamptz;
  tech_at timestamptz; customer_at timestamptz; completed_at timestamptz; started_at timestamptz; block_at timestamptz;
  tech_ok boolean := false; customer_ok boolean := false; completed_ok boolean := false; started_ok boolean := false; block_ok boolean := false;
  after_problem boolean := false; shared boolean := false; auto_tc boolean; auto_jip boolean; auto_pp boolean;
  rejected jsonb := CASE WHEN jsonb_typeof(r->'rejected') = 'array' THEN r->'rejected' ELSE '[]'::jsonb END;
  claims jsonb := CASE WHEN jsonb_typeof(r->'claims') = 'object' THEN r->'claims' ELSE '{}'::jsonb END;
  score integer := 0; outcome text; guard text; shown text; applied boolean := false;
  previous text; moved_to text; staff uuid[]; log_id bigint;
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
    -- The customer's confirmation and "work started": from the appointment day on.
    customer_since := greatest(since, (l.scheduled_date::timestamp AT TIME ZONE c.timezone));
    tech_at := marshmallow_private.job_start_quote_at(l, 'technician', evidence_since, tech_quote);
    IF customer_quote <> '' AND marshmallow_private.job_start_acknowledgement_only(customer_quote) THEN
      rejected := rejected || jsonb_build_array(jsonb_build_object('claim', 'customer_confirms', 'why', 'acknowledgement_only'));
    ELSE
      customer_at := marshmallow_private.job_start_quote_at(l, 'customer', customer_since, customer_quote);
    END IF;
    IF completed_quote <> '' AND NOT marshmallow_private.job_start_completed_wording(completed_quote) THEN
      rejected := rejected || jsonb_build_array(jsonb_build_object('claim', 'tech_completed', 'why', 'not_completed_wording'));
    ELSE
      completed_at := marshmallow_private.job_start_quote_at(l, 'technician', evidence_since, completed_quote);
    END IF;
    -- 20261231002900: work started, from the technician or the customer, their own
    -- words on or after the appointment day, and plainly saying it.
    IF started_quote <> '' AND (started_side IS NULL OR NOT marshmallow_private.job_start_started_wording(started_quote)) THEN
      rejected := rejected || jsonb_build_array(jsonb_build_object('claim', 'work_started', 'why', 'not_started_wording'));
    ELSIF started_quote <> '' THEN
      started_at := marshmallow_private.job_start_quote_at(l, started_side, customer_since, started_quote);
    END IF;
    IF r->>'blocked' = 'true' AND block_side IN ('technician', 'customer') THEN
      block_at := marshmallow_private.job_start_quote_at(l, block_side, evidence_since, block_quote);
    END IF;
    -- Quotes the worker sent that are not that person's own words in the window.
    IF tech_quote <> '' AND tech_at IS NULL THEN
      rejected := rejected || jsonb_build_array(jsonb_build_object('claim', 'tech_confirms', 'why', 'not_in_chat')); END IF;
    IF customer_quote <> '' AND customer_at IS NULL AND NOT marshmallow_private.job_start_acknowledgement_only(customer_quote) THEN
      rejected := rejected || jsonb_build_array(jsonb_build_object('claim', 'customer_confirms', 'why', 'not_in_chat')); END IF;
    IF completed_quote <> '' AND completed_at IS NULL AND marshmallow_private.job_start_completed_wording(completed_quote) THEN
      rejected := rejected || jsonb_build_array(jsonb_build_object('claim', 'tech_completed', 'why', 'not_in_chat')); END IF;
    IF started_quote <> '' AND started_at IS NULL AND started_side IS NOT NULL AND marshmallow_private.job_start_started_wording(started_quote) THEN
      rejected := rejected || jsonb_build_array(jsonb_build_object('claim', 'work_started', 'why', 'not_in_chat')); END IF;
    -- One technician message cannot prove two jobs (20261231002800).
    IF marshmallow_private.job_start_quote_shared(l.id, tech_quote, tech_at) THEN
      tech_at := NULL; shared := true;
      rejected := rejected || jsonb_build_array(jsonb_build_object('claim', 'tech_confirms', 'why', 'shared_with_another_job')); END IF;
    IF marshmallow_private.job_start_quote_shared(l.id, completed_quote, completed_at) THEN
      completed_at := NULL; shared := true;
      rejected := rejected || jsonb_build_array(jsonb_build_object('claim', 'tech_completed', 'why', 'shared_with_another_job')); END IF;
    IF started_side = 'technician' AND marshmallow_private.job_start_quote_shared(l.id, started_quote, started_at) THEN
      started_at := NULL; shared := true;
      rejected := rejected || jsonb_build_array(jsonb_build_object('claim', 'work_started', 'why', 'shared_with_another_job')); END IF;
    IF block_side = 'technician' AND marshmallow_private.job_start_quote_shared(l.id, block_quote, block_at) THEN
      block_at := NULL; shared := true;
      rejected := rejected || jsonb_build_array(jsonb_build_object('claim', 'blocked', 'why', 'shared_with_another_job')); END IF;

    tech_ok := tech_at IS NOT NULL;
    customer_ok := customer_at IS NOT NULL;
    completed_ok := completed_at IS NOT NULL;
    started_ok := started_at IS NOT NULL;
    block_ok := block_at IS NOT NULL;
    -- A verified completion after the verified problem: the problem was solved. It
    -- is never applied automatically; a person approves it (20261231002800).
    IF block_ok AND completed_ok AND completed_at > block_at THEN
      block_ok := false; after_problem := true;
    END IF;
    -- 20261231002900: work started after the problem ("rain stopped, I'm here")
    -- also solves it, but only a person moves it.
    IF block_ok AND started_ok AND started_at > block_at THEN
      block_ok := false; after_problem := true;
    END IF;
    IF r->>'blocked' = 'true' AND block_at IS NULL AND NOT after_problem THEN
      outcome := 'needs_review'; score := 0;
      guard := CASE WHEN shared THEN 'The technician''s message about a problem is the same one used for another job. Check which job it is about.'
        WHEN block_side IN ('technician', 'customer') AND marshmallow_private.job_start_quote_at(l, block_side, since, block_quote) IS NOT NULL
          THEN 'The problem the AI found was said before the day before the appointment. Check whether it still applies.'
        ELSE 'AI reported a problem but did not quote the technician''s or customer''s own words. Check the chats.' END;
    ELSIF block_ok AND block_side = 'technician' AND r->>'block_about' = 'unknown' THEN
      outcome := 'needs_review'; score := 0;
      guard := 'The technician reported a problem, but that part of his chat does not name this job. Check the chats.';
    ELSIF block_ok THEN
      outcome := 'blocked'; score := 0;
    ELSIF NOT marshmallow_private.job_start_eligible(l, c.timezone) THEN
      outcome := 'needs_review'; guard := 'Job is no longer eligible (status, schedule or a pending approval changed).';
    ELSIF completed_ok THEN
      -- Manager's rule (2026-12-09): the technician saying the job is completed decides.
      outcome := 'completed'; score := 100;
    ELSIF l.status = 'job_in_progress' THEN
      -- Already in progress: only a completion changes it.
      outcome := 'not_yet'; score := 0;
    ELSIF started_ok THEN
      -- 20261231002900: the work has started (arrived / on site / working).
      outcome := 'started'; score := 100;
    ELSIF l.status = 'tech_conversate_cx' THEN
      -- Contact already confirmed: only work started or a completion changes it.
      outcome := 'not_yet'; score := 0;
    ELSIF tech_ok AND customer_ok THEN
      -- Manager's rule (2026-12-19): both sides confirm they talked.
      outcome := 'conversation'; score := 100;
    ELSIF tech_ok OR customer_ok THEN
      outcome := 'suggested'; score := 60;
    ELSE
      outcome := 'not_yet'; score := 0;
    END IF;
  END IF;
  shown := left(coalesce(guard,
    CASE WHEN shared THEN 'Not counted: the technician''s message is the same one used for another job. ' ELSE '' END
      || CASE WHEN after_problem AND completed_ok THEN 'The technician said the job is completed after the problem was reported. '
              WHEN after_problem THEN 'Work started after the problem was reported. ' ELSE '' END
      || coalesce(r->>'reason', '')), 500);

  -- AI alerts go to the AI approvers (chosen / every Admin, and the Processors switched on).
  staff := marshmallow_private.ai_job_approvers();
  -- Each automatic move goes live on its own (mode On); after a reported problem a
  -- person always decides.
  auto_tc := c.mode = 'on' AND c.auto_tech_conversate;
  auto_jip := c.mode = 'on' AND c.auto_job_in_progress AND NOT after_problem;
  auto_pp := c.mode = 'on' AND c.auto_payment_pending AND NOT after_problem;

  IF outcome = 'conversation' AND auto_tc AND l.status = 'scheduled' THEN
    moved_to := 'tech_conversate_cx';
    PERFORM set_config('marshmallow.status_source', 'ai', true);
    EXECUTE format('UPDATE %I.%I SET status = $1, cs_tag = NULL, last_edited_by_name = $2, last_edited_at = now(), updated_at = now() WHERE id = $3 AND status = $4', 'public', 'leads')
      USING moved_to, 'AI Tech Conversate Cx', l.id, 'scheduled';
    applied := FOUND;
    PERFORM set_config('marshmallow.status_source', '', true);
    IF applied THEN
      INSERT INTO public.activity_logs(user_id, user_name, action, target_type, target_id, details)
        VALUES (NULL, 'AI Tech Conversate Cx', 'status_changed', 'lead', l.id::text, jsonb_build_object(
          'target_name', l.job_id, 'job_id', l.job_id, 'customer_name', l.customer_name,
          'status_from', 'scheduled', 'status_to', moved_to, 'set_by', 'ai',
          'changes', jsonb_build_object('status', jsonb_build_object('before', 'scheduled', 'after', moved_to)),
          'message', 'AI moved ' || l.job_id || ' to Tech Conversate Cx. Technician said: "' || left(tech_quote, 200)
            || '". Customer said: "' || left(customer_quote, 200) || '". Agreed schedule unchanged.')::text);
      PERFORM marshmallow_private.notify_lead(staff, l.id, 'ai_tech_conversate', '[AI] Tech Conversate Cx',
        format('AI moved "%s" (%s) to Tech Conversate Cx: the technician and the customer both say they talked. Customer said: "%s"',
          l.customer_name, l.job_id, left(customer_quote, 150)), NULL);
    END IF;
  ELSIF outcome = 'started' AND auto_jip AND l.status IN ('scheduled', 'tech_conversate_cx') THEN
    moved_to := 'job_in_progress';
    PERFORM set_config('marshmallow.status_source', 'ai', true);
    EXECUTE format('UPDATE %I.%I SET status = $1, cs_tag = NULL, last_edited_by_name = $2, last_edited_at = now(), updated_at = now() WHERE id = $3 AND status = $4', 'public', 'leads')
      USING moved_to, 'AI Job in Progress', l.id, l.status;
    applied := FOUND;
    PERFORM set_config('marshmallow.status_source', '', true);
    IF applied THEN
      INSERT INTO public.activity_logs(user_id, user_name, action, target_type, target_id, details)
        VALUES (NULL, 'AI Job in Progress', 'status_changed', 'lead', l.id::text, jsonb_build_object(
          'target_name', l.job_id, 'job_id', l.job_id, 'customer_name', l.customer_name,
          'status_from', l.status, 'status_to', moved_to, 'set_by', 'ai',
          'changes', jsonb_build_object('status', jsonb_build_object('before', l.status, 'after', moved_to)),
          'message', 'AI moved ' || l.job_id || ' to Job in Progress. '
            || CASE WHEN started_side = 'technician' THEN 'Technician' ELSE 'Customer' END || ' said: "' || left(started_quote, 200)
            || '". Agreed schedule unchanged.')::text);
      -- The status trigger already sent the Job in Progress alert; say it was AI.
      PERFORM marshmallow_private.notify_lead(staff, l.id, 'job_in_progress', '[Reminder] Job in Progress',
        format('AI moved "%s" (%s) to Job in Progress: the work has started. %s said: "%s"', l.customer_name, l.job_id,
          CASE WHEN started_side = 'technician' THEN 'Technician' ELSE 'Customer' END, left(started_quote, 150)), NULL);
    END IF;
  ELSIF outcome = 'completed' AND auto_pp THEN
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
  IF NOT applied THEN moved_to := NULL; END IF;

  -- Approval: Tech Conversate Cx (one side only, or both sides and not automatic).
  IF l.status = 'scheduled' AND NOT applied AND (outcome = 'suggested' OR (outcome = 'conversation' AND NOT auto_tc)) THEN
    IF previous IS DISTINCT FROM outcome THEN
      PERFORM marshmallow_private.notify_lead(staff, l.id, 'ai_conversate_suggestion', '[AI] Approval: Tech Conversate Cx',
        CASE WHEN outcome = 'conversation'
          THEN format('"%s" (%s): the technician and the customer both say they talked. %scheck and move it to Tech Conversate Cx. Customer said: "%s"',
            l.customer_name, l.job_id, CASE WHEN c.mode = 'trial' THEN 'Trial: ' ELSE 'Approval needed: ' END, left(customer_quote, 150))
          WHEN tech_ok
          THEN format('"%s" (%s): only the technician says he talked with the customer. Check and move it to Tech Conversate Cx. Technician said: "%s"',
            l.customer_name, l.job_id, left(tech_quote, 150))
          ELSE format('"%s" (%s): only the customer says the technician contacted them. Check and move it to Tech Conversate Cx. Customer said: "%s"',
            l.customer_name, l.job_id, left(customer_quote, 150)) END,
        NULL);
    END IF;
  ELSIF outcome <> 'unavailable' THEN
    PERFORM marshmallow_private.resolve_lead_alerts(l.id, ARRAY['ai_conversate_suggestion']);
  END IF;

  -- Approval: Job in Progress (the work started and it is not moved automatically).
  IF outcome = 'started' AND NOT applied AND l.status IN ('scheduled', 'tech_conversate_cx') THEN
    IF previous IS DISTINCT FROM outcome THEN
      PERFORM marshmallow_private.notify_lead(staff, l.id, 'ai_job_suggestion', '[AI] Approval: Job in Progress',
        format('"%s" (%s): the work has started.%s %scheck and move it to Job in Progress. %s said: "%s"',
          l.customer_name, l.job_id, CASE WHEN after_problem THEN ' A problem was reported before it.' ELSE '' END,
          CASE WHEN c.mode = 'trial' THEN 'Trial: ' ELSE 'Approval needed: ' END,
          CASE WHEN started_side = 'technician' THEN 'Technician' ELSE 'Customer' END, left(started_quote, 150)), NULL);
    END IF;
  ELSIF outcome <> 'unavailable' THEN
    PERFORM marshmallow_private.resolve_lead_alerts(l.id, ARRAY['ai_job_suggestion']);
  END IF;

  -- Approval: Payment Pending (the technician says the job is completed).
  IF outcome = 'completed' AND NOT auto_pp AND NOT applied AND l.status IN ('scheduled', 'tech_conversate_cx', 'job_in_progress') THEN
    IF previous IS DISTINCT FROM outcome THEN
      PERFORM marshmallow_private.notify_lead(staff, l.id, 'ai_payment_suggestion', '[AI] Approval: Payment Pending',
        format('"%s" (%s): the technician says the job is completed.%s %scheck and move it to Payment Pending. Technician said: "%s"',
          l.customer_name, l.job_id, CASE WHEN after_problem THEN ' A problem was reported before it.' ELSE '' END,
          CASE WHEN c.mode = 'trial' THEN 'Trial: ' ELSE 'Approval needed: ' END, left(completed_quote, 150)), NULL);
    END IF;
  ELSIF outcome <> 'unavailable' THEN
    PERFORM marshmallow_private.resolve_lead_alerts(l.id, ARRAY['ai_payment_suggestion']);
  END IF;

  -- Every check is kept; the queue holds only the latest.
  INSERT INTO marshmallow_private.job_start_check_log(lead_id, generation, mode, rules_version, model, status_at_check, decision, score,
    applied, moved_to, after_problem, reason, ai_note, tech_quote, tech_quote_at, customer_quote, completed_quote, completed_quote_at,
    started_quote, started_quote_at, started_side, block_quote, block_quote_at, block_side, claims, rejected)
  VALUES (l.id, q.generation, c.mode, CASE WHEN r->>'rules_version' ~ '^[0-9]{1,6}$' THEN (r->>'rules_version')::integer END,
    left(r->>'model', 100), l.status::text, outcome, score, applied, moved_to,
    after_problem, shown, left(r->>'ai_note', 500),
    CASE WHEN tech_ok THEN left(tech_quote, 300) END, tech_at,
    CASE WHEN customer_ok THEN left(customer_quote, 300) END,
    CASE WHEN completed_ok THEN left(completed_quote, 300) END, completed_at,
    CASE WHEN started_ok THEN left(started_quote, 300) END, started_at, CASE WHEN started_ok THEN started_side END,
    CASE WHEN block_at IS NOT NULL THEN left(block_quote, 300) END, block_at, CASE WHEN block_at IS NOT NULL THEN block_side END,
    claims, rejected)
  RETURNING id INTO log_id;

  UPDATE marshmallow_private.job_start_queue SET lease = NULL, lease_until = NULL, checked_at = now(),
    result = jsonb_build_object('decision', outcome, 'score', score, 'applied', applied, 'mode', c.mode,
      'reason', shown, 'ai_note', left(r->>'ai_note', 500), 'after_problem', after_problem, 'log_id', log_id,
      'rules_version', CASE WHEN r->>'rules_version' ~ '^[0-9]{1,6}$' THEN (r->>'rules_version')::integer END,
      'tech_quote', CASE WHEN tech_ok THEN left(tech_quote, 300) END,
      'customer_quote', CASE WHEN customer_ok THEN left(customer_quote, 300) END,
      'completed_quote', CASE WHEN completed_ok THEN left(completed_quote, 300) END,
      'started_quote', CASE WHEN started_ok THEN left(started_quote, 300) END,
      'started_side', CASE WHEN started_ok THEN started_side END,
      'moved_to', moved_to,
      'block_quote', CASE WHEN block_at IS NOT NULL THEN left(block_quote, 300) END,
      'block_side', CASE WHEN block_at IS NOT NULL THEN block_side END),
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

-- 10. job_start_monitor ----------------------------------------------------------
CREATE OR REPLACE FUNCTION public.job_start_monitor(p_input jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE
  a text := p_input->>'action'; who text := marshmallow_private.workflow_role();
  c marshmallow_private.job_start_config%rowtype; l public.leads%rowtype; q marshmallow_private.job_start_queue%rowtype;
  reason text := btrim(coalesce(p_input->>'reason', '')); output jsonb; name text; target text;
  off integer := greatest(least(coalesce((p_input->>'offset')::integer, 0), 100000), 0);
  n_days integer; auto_tc boolean; auto_jip boolean; auto_pp boolean; note text; d text;
BEGIN
  -- Technician chats are hidden from CS Admin and CS: Admin and Processor only.
  IF auth.uid() IS NULL OR who IS NULL OR who NOT IN ('admin', 'processor') THEN
    RAISE EXCEPTION 'Admin or Processor only' USING errcode = '42501'; END IF;
  IF a IS NULL OR a NOT IN ('status', 'explain', 'configure', 'approvers', 'retry', 'accept', 'reject', 'scorecard') THEN
    RAISE EXCEPTION 'Invalid action' USING errcode = '22023'; END IF;
  SELECT coalesce(full_name, 'Unknown user') INTO name FROM public.profiles WHERE id = auth.uid();
  SELECT * INTO c FROM marshmallow_private.job_start_config WHERE id;

  -- scorecard (Admin, read-only): how right the AI was, from the check log.
  IF a = 'scorecard' THEN
    IF who <> 'admin' THEN RAISE EXCEPTION 'Admin only' USING errcode = '42501'; END IF;
    n_days := greatest(least(coalesce(CASE WHEN p_input->>'days' ~ '^[0-9]{1,3}$' THEN (p_input->>'days')::integer END, 14), 90), 1);
    WITH logged AS MATERIALIZED (
      SELECT g.*, row_number() OVER (PARTITION BY g.lead_id ORDER BY g.checked_at DESC, g.id DESC) AS newest
      FROM marshmallow_private.job_start_check_log g WHERE g.checked_at >= now() - make_interval(days => n_days)
    ), scored AS MATERIALIZED (
      SELECT x.*, marshmallow_private.job_start_verdict(x.decision, x.status_at_check, x.review, x.outcome_status) AS verdict
      FROM logged x WHERE x.newest = 1 OR x.review IS NOT NULL OR x.outcome_status IS NOT NULL
    ), pp AS (
      SELECT count(*) FILTER (WHERE decision = 'completed' AND verdict = 'right')::int AS caught,
        count(*) FILTER (WHERE decision = 'completed' AND verdict = 'wrong')::int AS wrong,
        count(*) FILTER (WHERE decision NOT IN ('completed', 'unavailable') AND review IS DISTINCT FROM 'accepted'
          AND outcome_status IN ('payment_pending', 'payment_requested', 'job_done', 'paid', 'partial_paid'))::int AS missed
      FROM scored
    ), jip AS (
      SELECT count(*) FILTER (WHERE decision = 'started' AND verdict = 'right')::int AS right_n,
        count(*) FILTER (WHERE decision = 'started' AND verdict = 'wrong')::int AS wrong
      FROM scored
    ), tc AS (
      SELECT count(*) FILTER (WHERE decision = 'conversation' AND verdict = 'right')::int AS right_n,
        count(*) FILTER (WHERE decision = 'conversation' AND verdict = 'wrong')::int AS wrong
      FROM scored
    )
    SELECT jsonb_build_object('days', n_days,
      'checks', (SELECT count(*) FROM logged)::int,
      'unavailable', (SELECT count(*) FILTER (WHERE decision = 'unavailable') FROM logged)::int,
      'shared_quotes', (SELECT count(*) FROM logged WHERE rejected @> '[{"why":"shared_with_another_job"}]'::jsonb)::int,
      'by_decision', coalesce((SELECT jsonb_agg(t ORDER BY t.decision) FROM (
        SELECT decision, count(*)::int AS total, count(*) FILTER (WHERE verdict = 'right')::int AS right_n,
          count(*) FILTER (WHERE verdict = 'wrong')::int AS wrong, count(*) FILTER (WHERE verdict = 'missed')::int AS missed,
          count(*) FILTER (WHERE verdict = 'open')::int AS open
        FROM scored GROUP BY decision) t), '[]'::jsonb),
      -- Go-live advice only; the Admin still decides (Mode and automatic rules, with a reason).
      'gates', jsonb_build_array(
        (SELECT jsonb_build_object('rule', 'payment_pending', 'judged', caught + wrong, 'right_n', caught, 'wrong', wrong, 'missed', missed,
          'recall', CASE WHEN caught + missed > 0 THEN round(caught::numeric / (caught + missed), 2) END,
          'ready', caught + wrong >= 20 AND wrong = 0 AND caught + missed > 0 AND caught::numeric / (caught + missed) >= 0.6,
          'needs', 'At least 20 judged "completed" results, 0 wrong, and at least 60% of the office''s Payment Pending moves caught.') FROM pp),
        (SELECT jsonb_build_object('rule', 'job_in_progress', 'judged', right_n + wrong, 'right_n', right_n, 'wrong', wrong,
          'ready', right_n + wrong >= 15 AND wrong = 0,
          'needs', 'At least 15 judged "work started" results and 0 wrong.') FROM jip),
        (SELECT jsonb_build_object('rule', 'tech_conversate_cx', 'judged', right_n + wrong, 'right_n', right_n, 'wrong', wrong,
          'ready', right_n + wrong >= 15 AND wrong = 0,
          'needs', 'At least 15 judged "both sides talked" results and 0 wrong.') FROM tc)),
      'review', coalesce((SELECT jsonb_agg(t ORDER BY t.checked_at DESC) FROM (
        SELECT s.lead_id, j.job_id, s.decision, s.verdict, s.status_at_check, s.outcome_status, s.checked_at, s.reviewed_by_name, s.review_note,
          coalesce(s.completed_quote, s.started_quote, s.customer_quote, s.tech_quote, s.block_quote) AS quote
        FROM scored s JOIN public.leads j ON j.id = s.lead_id
        WHERE s.verdict IN ('wrong', 'missed') ORDER BY s.checked_at DESC LIMIT 25) t), '[]'::jsonb))
    INTO output;
    RETURN output;
  END IF;

  IF a = 'status' THEN
    WITH visible AS MATERIALIZED (
      SELECT j AS lead, j.id, jq.state, jq.generation, jq.checked_at, jq.result
      FROM marshmallow_private.job_start_queue jq JOIN public.leads j ON j.id = jq.lead_id
      WHERE (j.status IN ('scheduled', 'tech_conversate_cx', 'job_in_progress') OR (j.status = 'payment_pending' AND jq.result->>'decision' = 'completed'))
        AND jq.checked_at IS NOT NULL
        AND marshmallow_private.workflow_job_visible_to(auth.uid(), j)
    )
    SELECT jsonb_build_object('mode', c.mode, 'changed_at', c.changed_at, 'cooldown_until', c.cooldown_until,
      'daily_checks', CASE WHEN c.usage_date = current_date THEN c.daily_checks ELSE 0 END, 'daily_limit', 300,
      'ingestion_paused', marshmallow_private.schedule_ingestion_paused(), 'can_configure', who = 'admin',
      'auto_tech_conversate', c.auto_tech_conversate,
      'auto_job_in_progress', c.auto_job_in_progress, 'auto_payment_pending', c.auto_payment_pending,
      'can_approve', auth.uid() = ANY (marshmallow_private.ai_job_approvers()),
      'approvers_default', cardinality(marshmallow_private.ai_job_chosen_admins(c.approver_ids)) = 0,
      'approvers', (SELECT coalesce(jsonb_agg(jsonb_build_object('id', p.id, 'name', coalesce(p.full_name, 'Unknown user')) ORDER BY p.full_name, p.id), '[]'::jsonb)
        FROM public.profiles p WHERE p.id = ANY (marshmallow_private.ai_job_approvers())),
      -- 20261231002900: Admins are chosen (none = all); each Processor is on or off.
      'approver_options', CASE WHEN who = 'admin' THEN (SELECT coalesce(jsonb_agg(jsonb_build_object('id', p.id, 'name', coalesce(p.full_name, 'Unknown user'),
          'role', o.role, 'selected', p.id = ANY (marshmallow_private.ai_job_approver_choice(c.approver_ids))) ORDER BY o.role, p.full_name, p.id), '[]'::jsonb)
        FROM (SELECT ur.user_id, min(ur.role::text) AS role FROM public.user_roles ur WHERE ur.role::text IN ('admin', 'processor') GROUP BY ur.user_id) o
        JOIN public.profiles p ON p.id = o.user_id) END,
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

  -- explain (read-only): why the AI set this lead's current status.
  IF a = 'explain' THEN
    IF coalesce(p_input->>'leadId', '') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
      RAISE EXCEPTION 'Invalid lead' USING errcode = '22023'; END IF;
    SELECT * INTO l FROM public.leads WHERE id = (p_input->>'leadId')::uuid;
    IF NOT FOUND OR NOT marshmallow_private.workflow_job_visible_to(auth.uid(), l) THEN
      RAISE EXCEPTION 'Job is not available in your scope' USING errcode = '42501'; END IF;
    SELECT jsonb_build_object('lead_id', l.id, 'job_id', l.job_id, 'status', l.status, 'status_source', l.status_source,
      'move', CASE WHEN l.status_source = 'ai' THEN (
        SELECT jsonb_build_object('at', m.created_at, 'by', m.user_name, 'status_from', m.d->>'status_from',
          'status_to', m.d->>'status_to', 'message', m.d->>'message')
        FROM (SELECT x.created_at, x.user_name, x.details::jsonb AS d FROM public.activity_logs x
              WHERE x.target_type = 'lead' AND x.target_id = l.id::text AND x.user_id IS NULL
                AND x.user_name IN ('AI Job in Progress', 'AI Payment Pending', 'AI Tech Conversate Cx')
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
    IF p_input->>'mode' <> 'off' AND c.changed_at IS DISTINCT FROM (p_input->>'expectedChangedAt')::timestamptz THEN
      RAISE EXCEPTION 'Setting changed. Refresh and review it before saving.' USING errcode = 'PT409'; END IF;
    IF (p_input ? 'autoJobInProgress' AND jsonb_typeof(p_input->'autoJobInProgress') <> 'boolean')
      OR (p_input ? 'autoPaymentPending' AND jsonb_typeof(p_input->'autoPaymentPending') <> 'boolean')
      OR (p_input ? 'autoTechConversate' AND jsonb_typeof(p_input->'autoTechConversate') <> 'boolean') THEN
      RAISE EXCEPTION 'Automatic moves must be true or false' USING errcode = '22023'; END IF;
    auto_tc := coalesce((p_input->>'autoTechConversate')::boolean, c.auto_tech_conversate);
    auto_jip := coalesce((p_input->>'autoJobInProgress')::boolean, c.auto_job_in_progress);
    auto_pp := coalesce((p_input->>'autoPaymentPending')::boolean, c.auto_payment_pending);
    UPDATE marshmallow_private.job_start_config SET mode = p_input->>'mode', auto_tech_conversate = auto_tc,
      auto_job_in_progress = auto_jip, auto_payment_pending = auto_pp, changed_at = clock_timestamp() WHERE id;
    INSERT INTO public.activity_logs(user_id, user_name, action, target_type, target_id, details)
      VALUES (auth.uid(), name, 'job_start_monitor_configure', 'configuration', NULL, 'Mode ' || (p_input->>'mode')
        || CASE WHEN p_input->>'mode' = 'on' THEN ' (automatic: Tech Conversate Cx ' || CASE WHEN auto_tc THEN 'yes' ELSE 'no' END
          || ', Job in Progress ' || CASE WHEN auto_jip THEN 'yes' ELSE 'no' END
          || ', Payment Pending ' || CASE WHEN auto_pp THEN 'yes' ELSE 'no' END || ')' ELSE '' END || ': ' || reason);
    RETURN jsonb_build_object('saved', true);
  END IF;

  -- Admin chooses which Admins get the AI alerts (none = every Admin) and switches
  -- each Processor on or off (20261231002900).
  IF a = 'approvers' THEN
    IF who <> 'admin' THEN RAISE EXCEPTION 'Admin only' USING errcode = '42501'; END IF;
    IF length(reason) NOT BETWEEN 10 AND 2000 THEN RAISE EXCEPTION 'Enter a reason (10–2000 characters)' USING errcode = '22023'; END IF;
    IF jsonb_typeof(p_input->'approverIds') IS DISTINCT FROM 'array' OR jsonb_array_length(p_input->'approverIds') > 20
      OR EXISTS (SELECT 1 FROM jsonb_array_elements(p_input->'approverIds') e
        WHERE jsonb_typeof(e) <> 'string' OR e #>> '{}' !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$') THEN
      RAISE EXCEPTION 'Choose the approvers again' USING errcode = '22023'; END IF;
    IF EXISTS (SELECT 1 FROM jsonb_array_elements_text(p_input->'approverIds') e(id)
      WHERE NOT EXISTS (SELECT 1 FROM public.user_roles ur WHERE ur.user_id = e.id::uuid AND ur.role::text IN ('admin', 'processor'))) THEN
      RAISE EXCEPTION 'Only Admins and Processors can approve AI suggestions' USING errcode = '22023'; END IF;
    UPDATE marshmallow_private.job_start_config
      SET approver_ids = ARRAY(SELECT DISTINCT e.id::uuid FROM jsonb_array_elements_text(p_input->'approverIds') e(id)) WHERE id;
    PERFORM marshmallow_private.close_ai_job_alerts_of_non_approvers();
    INSERT INTO public.activity_logs(user_id, user_name, action, target_type, target_id, details)
      VALUES (auth.uid(), name, 'job_start_monitor_approvers', 'configuration', NULL,
        'AI approvers: ' || coalesce((SELECT string_agg(coalesce(p.full_name, p.id::text), ', ' ORDER BY p.full_name)
          FROM public.profiles p WHERE p.id = ANY (marshmallow_private.ai_job_approvers())), 'none')
        || CASE WHEN NOT EXISTS (SELECT 1 FROM public.user_roles ur WHERE ur.role::text = 'admin' AND ur.user_id IN
             (SELECT e.id::uuid FROM jsonb_array_elements_text(p_input->'approverIds') e(id))) THEN ' (all Admins)' ELSE '' END || '. ' || reason);
    RETURN jsonb_build_object('saved', true);
  END IF;

  SELECT * INTO l FROM public.leads WHERE id = (p_input->>'leadId')::uuid FOR UPDATE;
  IF NOT FOUND OR NOT marshmallow_private.workflow_job_visible_to(auth.uid(), l) THEN
    RAISE EXCEPTION 'Job is not available in your scope' USING errcode = '42501'; END IF;
  SELECT * INTO q FROM marshmallow_private.job_start_queue WHERE lead_id = l.id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'This job has not been checked yet' USING errcode = '22023'; END IF;

  IF a = 'retry' THEN
    IF l.status NOT IN ('scheduled', 'tech_conversate_cx', 'job_in_progress') THEN
      RAISE EXCEPTION 'Job is no longer Scheduled, Tech Conversate Cx or In Progress' USING errcode = 'PT409'; END IF;
    UPDATE marshmallow_private.job_start_queue SET generation = generation + 1, state = 'pending', available_at = now(),
      attempts = 0, lease = NULL, lease_until = NULL WHERE lead_id = l.id;
    RETURN jsonb_build_object('saved', true);
  END IF;

  name := coalesce(name, 'Unknown user');
  -- reject: an AI approver marks the current AI result wrong. Changes no lead.
  IF a = 'reject' THEN
    IF NOT auth.uid() = ANY (marshmallow_private.ai_job_approvers()) THEN
      RAISE EXCEPTION 'Only the AI approver can mark AI results wrong' USING errcode = '42501'; END IF;
    note := nullif(btrim(coalesce(p_input->>'note', '')), '');
    IF length(note) > 500 THEN RAISE EXCEPTION 'Keep the note under 500 characters' USING errcode = '22023'; END IF;
    IF q.state <> 'checked' OR NOT coalesce(q.result->>'decision' IN ('suggested', 'confirmed', 'conversation', 'started', 'completed', 'blocked'), false)
      OR q.result ? 'accepted_by' OR q.result ? 'rejected_by'
      OR (p_input ? 'generation' AND q.generation IS DISTINCT FROM (p_input->>'generation')::integer) THEN
      RAISE EXCEPTION 'The AI result changed. Refresh and review it.' USING errcode = 'PT409'; END IF;
    UPDATE marshmallow_private.job_start_queue SET result = result || jsonb_build_object('rejected_by', name, 'rejected_at', now())
      WHERE lead_id = l.id;
    UPDATE marshmallow_private.job_start_check_log SET review = 'rejected', reviewed_by = auth.uid(), reviewed_by_name = name,
        reviewed_at = clock_timestamp(), review_note = note
      WHERE id = coalesce(CASE WHEN q.result->>'log_id' ~ '^[0-9]{1,18}$' THEN (q.result->>'log_id')::bigint END,
        (SELECT x.id FROM marshmallow_private.job_start_check_log x WHERE x.lead_id = l.id ORDER BY x.checked_at DESC, x.id DESC LIMIT 1));
    PERFORM marshmallow_private.resolve_lead_alerts(l.id, ARRAY['ai_job_suggestion', 'ai_payment_suggestion', 'ai_payment_pending',
      'ai_conversate_suggestion', 'ai_tech_conversate']);
    INSERT INTO public.activity_logs(user_id, user_name, action, target_type, target_id, details)
      VALUES (auth.uid(), name, 'job_start_monitor_reject', 'lead', l.id::text, jsonb_build_object(
        'target_name', l.job_id, 'job_id', l.job_id, 'decision', q.result->>'decision',
        'message', name || ' marked the AI result for ' || l.job_id || ' wrong' || coalesce(': ' || note, '.'))::text);
    RETURN jsonb_build_object('saved', true);
  END IF;

  -- accept: an AI approver approves the AI result (20261231002900 targets):
  --   suggested / conversation / (old) confirmed on Scheduled         -> Tech Conversate Cx
  --   started on Scheduled or Tech Conversate Cx                      -> Job in Progress
  --   completed on Scheduled, Tech Conversate Cx or Job in Progress   -> Payment Pending
  IF NOT auth.uid() = ANY (marshmallow_private.ai_job_approvers()) THEN
    RAISE EXCEPTION 'Only the AI approver can accept AI suggestions' USING errcode = '42501'; END IF;
  d := q.result->>'decision';
  IF q.state <> 'checked' OR NOT coalesce(d IN ('suggested', 'confirmed', 'conversation', 'started', 'completed') AND NOT coalesce((q.result->>'applied')::boolean, false), false)
    OR q.result ? 'accepted_by' OR q.result ? 'rejected_by'
    OR (p_input ? 'generation' AND q.generation IS DISTINCT FROM (p_input->>'generation')::integer) THEN
    RAISE EXCEPTION 'The AI suggestion changed. Refresh and review it.' USING errcode = 'PT409'; END IF;
  IF d = 'completed' THEN
    IF l.status NOT IN ('scheduled', 'tech_conversate_cx', 'job_in_progress') THEN
      RAISE EXCEPTION 'Job is no longer Scheduled, Tech Conversate Cx or In Progress. Refresh.' USING errcode = 'PT409'; END IF;
    target := 'payment_pending';
  ELSIF d = 'started' THEN
    IF l.status NOT IN ('scheduled', 'tech_conversate_cx') THEN
      RAISE EXCEPTION 'Job is no longer Scheduled or Tech Conversate Cx. Refresh.' USING errcode = 'PT409'; END IF;
    target := 'job_in_progress';
  ELSE
    IF l.status <> 'scheduled' THEN RAISE EXCEPTION 'Job is no longer Scheduled. Refresh.' USING errcode = 'PT409'; END IF;
    target := 'tech_conversate_cx';
  END IF;
  IF p_input ? 'to' AND p_input->>'to' IS DISTINCT FROM target THEN
    RAISE EXCEPTION 'The AI suggestion changed. Refresh and review it.' USING errcode = 'PT409'; END IF;
  -- A person makes this change: the AI marker is not set.
  EXECUTE format('UPDATE %I.%I SET status = $1, cs_tag = NULL, last_edited_by = $2, last_edited_by_name = $3, last_edited_at = now(), updated_at = now() WHERE id = $4 AND status = $5', 'public', 'leads')
    USING target, auth.uid(), name, l.id, l.status;
  UPDATE marshmallow_private.job_start_queue SET result = result || jsonb_build_object('accepted_by', name, 'accepted_at', now())
    WHERE lead_id = l.id;
  UPDATE marshmallow_private.job_start_check_log SET review = 'accepted', reviewed_by = auth.uid(), reviewed_by_name = name,
      reviewed_at = clock_timestamp()
    WHERE id = coalesce(CASE WHEN q.result->>'log_id' ~ '^[0-9]{1,18}$' THEN (q.result->>'log_id')::bigint END,
      (SELECT x.id FROM marshmallow_private.job_start_check_log x WHERE x.lead_id = l.id ORDER BY x.checked_at DESC, x.id DESC LIMIT 1));
  INSERT INTO public.activity_logs(user_id, user_name, action, target_type, target_id, details)
    VALUES (auth.uid(), name, 'status_changed', 'lead', l.id::text, jsonb_build_object(
      'target_name', l.job_id, 'job_id', l.job_id, 'customer_name', l.customer_name,
      'status_from', l.status, 'status_to', target, 'ai_suggestion', true,
      'changes', jsonb_build_object('status', jsonb_build_object('before', l.status, 'after', target)),
      'message', name || ' accepted the AI suggestion: ' || l.job_id || ' to '
        || CASE target WHEN 'payment_pending' THEN 'Payment Pending' WHEN 'job_in_progress' THEN 'Job in Progress' ELSE 'Tech Conversate Cx' END || '.')::text);
  RETURN jsonb_build_object('saved', true, 'status', target);
END $$;
REVOKE ALL ON FUNCTION public.job_start_monitor(jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.job_start_monitor(jsonb) TO authenticated;

COMMIT;

-- 11. Copilot status list (separate statement: the copilot functions may be absent
-- in an isolated test database; production has them since 20261013045711).
DO $do$
BEGIN
  IF to_regprocedure('public.copilot_status_visible(text,text)') IS NOT NULL THEN
    EXECUTE $fn$
CREATE OR REPLACE FUNCTION public.copilot_visible_statuses() RETURNS text[]
LANGUAGE sql STABLE SECURITY INVOKER SET search_path='' AS $$
 SELECT COALESCE(array_agg(s),ARRAY[]::text[]) FROM unnest(ARRAY[
  'waiting_complete_details','urgent_job','quote_sent_waiting','post_visit_quote_sent_waiting',
  'post_visit_confirmation','activate_customer','quote_sent_need_follow_up','needs_quote','tech_making_quote',
  'quote_change','waiting_customer_response','need_tech','scheduled','tech_conversate_cx','job_in_progress','needs_reschedule',
  'job_done','payment_pending','cancellation_requested','cancelled','paid','partial_paid','payment_requested',
  'scammed','pending_to_send','quote_updated']) s WHERE public.copilot_status_visible(s,NULL);
$$;
$fn$;
  END IF;
END $do$;
