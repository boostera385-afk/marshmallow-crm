-- =============================================================================
-- Migration : 20261231002800_ai_job_check_log_and_noise_fixes.sql
-- Purpose   : AI Job in Progress / Payment Pending: keep every check, measure it
--             against what the office did, cut the noise found in the 2026-12-11
--             trial review, and let each automatic move go live on its own.
--
-- DEFECT (read-only review of production, 2026-12-11, 101 checked jobs):
--   * Each check overwrote the queue row's only result (and its accepted_by), so
--     the Trial could not be audited: 0 shadow predictions, no per-check history.
--   * The same technician message was cited for two jobs (LD-A3FJ0Z, LD-K974D9).
--   * A problem anywhere since the lead was created blocked the job for good:
--     jobs that later went ahead / were paid stayed "blocked" (LD-PNTAHL,
--     LD-0ERZYI, LD-SVJDDN), and a later "job completed" could never win.
--   * "Done. They paid venmo if you have that" / "Project complete. I've sent over
--     your cut" style completions: one "if" anywhere vetoed the whole message.
--   * A technician's matching details message ("Customer name … number …") often
--     fell outside the last 80 chat events, so his replies were not tied to the job.
--
-- WHAT
--   1. job_start_config.auto_job_in_progress / auto_payment_pending (default true =
--      today's meaning of mode On). In mode On a rule that is not automatic sends
--      the approval alert instead (like Trial). Trial and Off are unchanged.
--   2. marshmallow_private.job_start_check_log: one append-only row per finished
--      check (decision, verified quotes and their message times, the AI's claims,
--      claims that did not pass and why, rules version, model, review by a person,
--      and the lead's next status change by a person = the outcome).
--   3. Trigger leads_job_start_judge (AFTER UPDATE OF status): the first status
--      change by a person or the system after a check is that check's outcome
--      (latest check of the lead, last 7 days). The AI's own moves never judge it.
--      When the lead leaves Scheduled / Job in Progress the queue result is marked
--      superseded (kept for the panel and the hover card). Never blocks an update.
--   4. job_start_quote_at (message time of a verified quote) and
--      job_start_quote_shared (same technician message already used for another
--      job in 14 days -> not counted for this one).
--   5. job_start_completed_wording: negations, "almost", "tomorrow", "coming back",
--      parts/return wording still veto the whole message; plans and conditions
--      ("will", "if", "when", a question) only veto the sentence that says done.
--      "I sent your cut / our share" (the share is paid after the job) counts.
--      Kept equal to isCompletedWording in _shared/job-start.ts (test).
--   6. finish_job_start_check (body from 20261231002500): problems count from the
--      day before the appointment (like contact evidence); a verified completion
--      AFTER the verified problem -> 'completed' with after_problem = true, which
--      is NEVER applied automatically (approval alert in every mode); shared
--      technician quotes are refused; every check is logged; the queue result keeps
--      ai_note, after_problem, rules_version and log_id.
--   7. claim_job_start_checks: adds customer_phone, other jobs' phone/address (the
--      worker uses them to tie chat lines to jobs and never sends them to the AI)
--      and tech_details: the newest office text in the technician chat carrying
--      this customer's phone (the details message), even past the last 80 events.
--   8. job_start_monitor (body from 20261231002500):
--      * status: auto rule flags; configure takes autoJobInProgress / autoPaymentPending;
--      * accept: refuses a result marked wrong; records the review in the log;
--      * new 'reject' (AI approvers): marks the current AI result wrong (optional
--        note), audited, closes that lead's AI alerts. Changes no lead.
--      * new 'scorecard' (Admin, read-only): per decision right / wrong / missed /
--        open from the log, Payment Pending recall, go-live gates (advice only:
--        Payment Pending >= 20 judged, 0 wrong, recall >= 60%; Job in Progress
--        (customer) >= 15 judged, 0 wrong; technician-only stays a suggestion), and
--        the latest wrong / missed jobs.
--
-- NOT CHANGED: mode (stays Trial), approvers, eligibility, the 300/day limit, the
--   agreed schedule (never written), Paid / Partial Paid / Cancelled (never set by
--   AI), approvals, RLS policies and grants of existing tables, explain. No
--   UPDATE public.leads in this migration. Idempotent (IF NOT EXISTS, CREATE OR
--   REPLACE, DROP TRIGGER IF EXISTS).
--
-- APPLY: supabase migration list, then this file; then deploy Edge Function
--   job-start-monitor (rules version 2). Either order works: the old worker sends
--   no claims/ai_note (logged as empty) and ignores the new claim fields.
-- HARNESS: supabase/tests/173_ai_job_check_log.sql
--   (node scripts/test-job-start-db.mjs <pglite dir>, isolated).
-- ROLLBACK: re-run sections 3 and 4 of 20261231002500_ai_job_approvers.sql
--   (finish_job_start_check, job_start_monitor), section 4 of
--   20261231001200_ai_job_in_progress.sql (claim_job_start_checks) and the
--   job_start_completed_wording function of 20261231001900; then
--   DROP TRIGGER IF EXISTS leads_job_start_judge ON public.leads;
--   DROP FUNCTION IF EXISTS marshmallow_private.job_start_judge(),
--     marshmallow_private.job_start_verdict(text, text, text, text),
--     marshmallow_private.job_start_quote_shared(uuid, text, timestamptz),
--     marshmallow_private.job_start_quote_at(public.leads, text, timestamptz, text),
--     marshmallow_private.job_start_tech_details(public.leads);
--   ALTER TABLE marshmallow_private.job_start_config DROP COLUMN IF EXISTS auto_job_in_progress,
--     DROP COLUMN IF EXISTS auto_payment_pending;
--   DROP TABLE IF EXISTS marshmallow_private.job_start_check_log (deletes the
--   collected check history; keep it unless it must go). No lead data to restore.
-- =============================================================================

BEGIN;

-- 1. Each automatic move can go live on its own ------------------------------
ALTER TABLE marshmallow_private.job_start_config
  ADD COLUMN IF NOT EXISTS auto_job_in_progress boolean NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS auto_payment_pending boolean NOT NULL DEFAULT true;

-- 2. Check log (append-only, private) ------------------------------------------
CREATE TABLE IF NOT EXISTS marshmallow_private.job_start_check_log (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  lead_id uuid NOT NULL REFERENCES public.leads(id) ON DELETE CASCADE,
  generation integer NOT NULL,
  checked_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  mode text NOT NULL,
  rules_version integer,
  model text,
  status_at_check text NOT NULL,
  decision text NOT NULL,
  score integer NOT NULL DEFAULT 0,
  applied boolean NOT NULL DEFAULT false,
  moved_to text,
  after_problem boolean NOT NULL DEFAULT false,
  reason text,
  ai_note text,
  tech_quote text, tech_quote_at timestamptz,
  customer_quote text,
  completed_quote text, completed_quote_at timestamptz,
  block_quote text, block_quote_at timestamptz, block_side text,
  claims jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(claims) = 'object'),
  rejected jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(rejected) = 'array'),
  review text CHECK (review IN ('accepted', 'rejected')),
  reviewed_by uuid, reviewed_by_name text, reviewed_at timestamptz, review_note text,
  outcome_status text, outcome_source text CHECK (outcome_source IN ('human', 'system')), outcome_at timestamptz
);
CREATE INDEX IF NOT EXISTS job_start_check_log_lead_idx ON marshmallow_private.job_start_check_log (lead_id, checked_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS job_start_check_log_time_idx ON marshmallow_private.job_start_check_log (checked_at DESC);
ALTER TABLE marshmallow_private.job_start_check_log ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON marshmallow_private.job_start_check_log FROM PUBLIC, anon, authenticated;

-- 3. Quote helpers ----------------------------------------------------------------
-- The newest time p_quote appears in that person's own words (same rules as
-- job_start_quote_ok: their text, or their line of a stored call transcript).
CREATE OR REPLACE FUNCTION marshmallow_private.job_start_quote_at(l public.leads, p_side text, p_since timestamptz, p_quote text)
RETURNS timestamptz LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
  SELECT CASE WHEN length(btrim(coalesce(p_quote, ''))) >= 2 AND p_side IN ('technician', 'customer') THEN greatest(
    (SELECT max(m.message_time) FROM marshmallow_private.job_start_conversations(l) v
      JOIN public.quo_messages m ON m.conversation_id = v.id
      WHERE v.side = p_side AND m.message_time >= p_since
        AND marshmallow_private.schedule_event_kind(m.quo_message_id) = 'text'
        AND m.sender = 'customer' AND lower(coalesce(m.direction, '')) IN ('inbound', 'incoming')
        AND position(btrim(p_quote) IN m.text) > 0),
    (SELECT max(m.message_time) FROM marshmallow_private.job_start_conversations(l) v
      JOIN public.quo_messages m ON m.conversation_id = v.id
      CROSS JOIN LATERAL jsonb_array_elements(marshmallow_private.schedule_dialogue(m.raw_payload, ARRAY[v.party_key])) seg
      WHERE v.side = p_side AND v.party_key IS NOT NULL AND m.message_time >= p_since
        AND marshmallow_private.schedule_event_kind(m.quo_message_id) = 'call_transcript'
        AND seg->>'speaker' = 'customer' AND position(btrim(p_quote) IN seg->>'content') > 0)) END;
$$;
REVOKE ALL ON FUNCTION marshmallow_private.job_start_quote_at(public.leads, text, timestamptz, text) FROM PUBLIC, anon, authenticated;

-- The same technician message (same words, same time) already counted for another
-- job in the last 14 days: a message about two jobs proves neither.
CREATE OR REPLACE FUNCTION marshmallow_private.job_start_quote_shared(p_lead uuid, p_quote text, p_at timestamptz)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
  SELECT p_at IS NOT NULL AND EXISTS (
    SELECT 1 FROM marshmallow_private.job_start_check_log g
    WHERE g.lead_id <> p_lead AND g.checked_at >= now() - interval '14 days'
      AND ((g.tech_quote = left(btrim(p_quote), 300) AND g.tech_quote_at = p_at)
        OR (g.completed_quote = left(btrim(p_quote), 300) AND g.completed_quote_at = p_at)
        OR (g.block_side = 'technician' AND g.block_quote = left(btrim(p_quote), 300) AND g.block_quote_at = p_at)));
$$;
REVOKE ALL ON FUNCTION marshmallow_private.job_start_quote_shared(uuid, text, timestamptz) FROM PUBLIC, anon, authenticated;

-- 4. Completion wording (kept equal to isCompletedWording in _shared/job-start.ts) --
-- The whole message is vetoed by a negation, "almost", "tomorrow", "coming back",
-- a return visit or work still needed. Plans and conditions only veto the sentence
-- that says done, so "Job completed. They paid venmo if you have that" counts.
CREATE OR REPLACE FUNCTION marshmallow_private.job_start_completed_wording(p_text text) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path='' AS $$
  SELECT coalesce(
    -- global-not
    p_text !~* '\m(not|never|haven''?t|hasn''?t|didn''?t|isn''?t|wasn''?t|won''?t|almost|nearly|tomorrow|later|yet|until|still|need to|needs to|have to|has to|coming back|come back|go back|return|another visit|next visit|other company|another company|someone else|somebody else)\M'
    AND EXISTS (
      SELECT 1 FROM regexp_split_to_table(regexp_replace(p_text, '([.!?])\s+', E'\\1\n', 'g'), '\n+') AS s(part)
      WHERE (
        -- completed
        s.part ~* '\m(done|finished|finish|completed|complete|all set|wrapped up)\M'
        -- share-sent
        OR s.part ~* '\m(sent|zelled|transferred)( over)?( you)?( over)? (your|our|the) (cut|share|shares)\M|\m(your|our|the) (cut|share|shares) (is |has been |was )?(sent|paid|transferred)\M')
        AND position('?' IN s.part) = 0
        -- sentence-not
        AND s.part !~* '\m(will|going to|gonna|plan to|soon|when|once|after|if)\M'), false);
$$;
REVOKE ALL ON FUNCTION marshmallow_private.job_start_completed_wording(text) FROM PUBLIC, anon, authenticated;

-- 5. Was the AI right? From the person's review, else the next status change -----
CREATE OR REPLACE FUNCTION marshmallow_private.job_start_verdict(p_decision text, p_status_at_check text, p_review text, p_outcome text)
RETURNS text LANGUAGE sql IMMUTABLE SET search_path='' AS $$
  SELECT CASE
    WHEN p_decision IS NULL OR p_decision IN ('unavailable', 'needs_review') THEN 'not_scored'
    WHEN p_review = 'rejected' THEN 'wrong'
    WHEN p_review = 'accepted' THEN 'right'
    WHEN p_outcome IS NULL THEN 'open'
    WHEN p_decision = 'completed' THEN
      CASE WHEN p_outcome IN ('payment_pending', 'payment_requested', 'job_done', 'paid', 'partial_paid') THEN 'right' ELSE 'wrong' END
    WHEN p_decision IN ('confirmed', 'suggested') THEN
      CASE WHEN p_outcome IN ('job_in_progress', 'payment_pending', 'payment_requested', 'job_done', 'paid', 'partial_paid') THEN 'right' ELSE 'wrong' END
    WHEN p_decision = 'blocked' THEN
      CASE WHEN p_outcome IN ('job_in_progress', 'payment_pending', 'payment_requested', 'job_done', 'paid', 'partial_paid') THEN 'wrong' ELSE 'right' END
    WHEN p_decision = 'not_yet' THEN
      CASE WHEN p_status_at_check = 'scheduled' AND p_outcome IN ('job_in_progress', 'payment_pending', 'payment_requested', 'job_done', 'paid', 'partial_paid') THEN 'missed'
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
    IF NEW.status::text NOT IN ('scheduled', 'job_in_progress') THEN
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

-- 7. The details message the office sent the technician for this customer ---------
CREATE OR REPLACE FUNCTION marshmallow_private.job_start_tech_details(l public.leads) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
  SELECT jsonb_build_object('id', m.id, 'kind', 'text', 'sender', m.sender, 'direction', m.direction, 'text', left(m.text, 600),
    'message_time', m.message_time, 'quo_message_id', m.quo_message_id, 'dialogue', '[]'::jsonb)
  FROM marshmallow_private.job_start_conversations(l) v
  JOIN public.quo_messages m ON m.conversation_id = v.id
  WHERE v.side = 'technician' AND m.message_time >= marshmallow_private.job_start_window(l)
    AND m.sender = 'agent' AND marshmallow_private.schedule_event_kind(m.quo_message_id) = 'text'
    AND marshmallow_private.schedule_phone_key(l.customer_phone) IS NOT NULL
    AND strpos(regexp_replace(coalesce(m.text, ''), '\D', '', 'g'), marshmallow_private.schedule_phone_key(l.customer_phone)) > 0
  ORDER BY m.message_time DESC, m.id DESC LIMIT 1;
$$;
REVOKE ALL ON FUNCTION marshmallow_private.job_start_tech_details(public.leads) FROM PUBLIC, anon, authenticated;

-- 8. Claim (worker only): adds phones for job matching and the details message ---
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
      -- 20261231002800: phones and addresses tie chat lines to jobs in the worker;
      -- they are never sent to the AI.
      'customer_phone', l.customer_phone,
      -- Other recent jobs of the same technician, so the AI can ignore them.
      'other_jobs', coalesce((SELECT jsonb_agg(jsonb_build_object('job_id', o.job_id, 'customer_name', o.customer_name,
          'customer_phone', o.customer_phone, 'address', o.address))
        FROM (SELECT o.job_id, o.customer_name, o.customer_phone, o.address FROM public.leads o
              WHERE o.id <> l.id AND o.created_at >= now() - interval '30 days'
                AND marshmallow_private.schedule_phone_key(o.tech_number) = marshmallow_private.schedule_phone_key(l.tech_number)
              ORDER BY o.created_at DESC LIMIT 20) o), '[]'::jsonb),
      'tech_details', marshmallow_private.job_start_tech_details(l),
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
  block_quote text := btrim(coalesce(r->>'block_quote', ''));
  block_side text := r->>'block_side';
  since timestamptz; evidence_since timestamptz; customer_since timestamptz;
  tech_at timestamptz; customer_at timestamptz; completed_at timestamptz; block_at timestamptz;
  tech_ok boolean := false; customer_ok boolean := false; completed_ok boolean := false; block_ok boolean := false;
  after_problem boolean := false; shared boolean := false; auto_jip boolean; auto_pp boolean;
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
    -- The customer's confirmation: from the appointment day on, and never a bare
    -- acknowledgement of our own message (20261231002300).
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
    -- 20261231002800: a problem counts from the day before the appointment on, like
    -- the contact evidence (scheduling trouble before that was already resolved by
    -- scheduling the job).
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
    -- One technician message cannot prove two jobs (20261231002800).
    IF marshmallow_private.job_start_quote_shared(l.id, tech_quote, tech_at) THEN
      tech_at := NULL; shared := true;
      rejected := rejected || jsonb_build_array(jsonb_build_object('claim', 'tech_confirms', 'why', 'shared_with_another_job')); END IF;
    IF marshmallow_private.job_start_quote_shared(l.id, completed_quote, completed_at) THEN
      completed_at := NULL; shared := true;
      rejected := rejected || jsonb_build_array(jsonb_build_object('claim', 'tech_completed', 'why', 'shared_with_another_job')); END IF;
    IF block_side = 'technician' AND marshmallow_private.job_start_quote_shared(l.id, block_quote, block_at) THEN
      block_at := NULL; shared := true;
      rejected := rejected || jsonb_build_array(jsonb_build_object('claim', 'blocked', 'why', 'shared_with_another_job')); END IF;

    tech_ok := tech_at IS NOT NULL;
    customer_ok := customer_at IS NOT NULL;
    completed_ok := completed_at IS NOT NULL;
    block_ok := block_at IS NOT NULL;
    -- A verified completion after the verified problem: the problem was solved. It
    -- is never applied automatically; a person approves it (20261231002800).
    IF block_ok AND completed_ok AND completed_at > block_at THEN
      block_ok := false; after_problem := true;
    END IF;
    -- Customer rule (2026-12-07): the customer's own confirmation decides (100);
    -- a technician-only confirmation is a suggestion for a person (60).
    score := CASE WHEN customer_ok OR completed_ok THEN 100 WHEN tech_ok THEN 60 ELSE 0 END;
    IF r->>'blocked' = 'true' AND block_at IS NULL AND NOT after_problem THEN
      outcome := 'needs_review'; score := 0;
      guard := CASE WHEN shared THEN 'The technician''s message about a problem is the same one used for another job. Check which job it is about.'
        WHEN block_side IN ('technician', 'customer') AND marshmallow_private.job_start_quote_at(l, block_side, since, block_quote) IS NOT NULL
          THEN 'The problem the AI found was said before the day before the appointment. Check whether it still applies.'
        ELSE 'AI reported a problem but did not quote the technician''s or customer''s own words. Check the chats.' END;
    ELSIF block_ok AND block_side = 'technician' AND r->>'block_about' = 'unknown' THEN
      -- 20261231002800: a technician line from a part of his chat that names no job
      -- still stops every move, but it is not shown as this job's problem.
      outcome := 'needs_review'; score := 0;
      guard := 'The technician reported a problem, but that part of his chat does not name this job. Check the chats.';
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
  shown := left(coalesce(guard,
    CASE WHEN shared THEN 'Not counted: the technician''s message is the same one used for another job. ' ELSE '' END
      || CASE WHEN after_problem THEN 'The technician said the job is completed after the problem was reported. ' ELSE '' END
      || coalesce(r->>'reason', '')), 500);

  -- 20261231002500: AI alerts go to the AI approvers only (default: Admins).
  staff := marshmallow_private.ai_job_approvers();
  -- 20261231002800: each automatic move goes live on its own; a completion after
  -- a reported problem always waits for a person.
  auto_jip := c.mode = 'on' AND c.auto_job_in_progress;
  auto_pp := c.mode = 'on' AND c.auto_payment_pending AND NOT after_problem;

  IF outcome = 'confirmed' AND auto_jip THEN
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

  -- Suggestion alert: a Scheduled job a person should look at and move. Sent when
  -- the result becomes a suggestion (not again for the same result); closed when
  -- a later check no longer suggests it. An unavailable check keeps what was there.
  IF l.status = 'scheduled' AND NOT applied AND (outcome = 'suggested' OR (outcome = 'confirmed' AND NOT auto_jip)) THEN
    IF previous IS DISTINCT FROM outcome THEN
      PERFORM marshmallow_private.notify_lead(staff, l.id, 'ai_job_suggestion', '[AI] Suggestion: Job in Progress',
        CASE WHEN outcome = 'suggested'
          THEN format('"%s" (%s): the technician says he reached the customer. Check and move it to Job in Progress. Technician said: "%s"', l.customer_name, l.job_id, left(tech_quote, 150))
          ELSE format('"%s" (%s): the customer says the technician contacted them. %scheck and move it to Job in Progress. Customer said: "%s"',
            l.customer_name, l.job_id, CASE WHEN c.mode = 'trial' THEN 'Trial: ' ELSE 'Approval needed: ' END, left(customer_quote, 150)) END,
        NULL);
    END IF;
  ELSIF outcome <> 'unavailable' THEN
    PERFORM marshmallow_private.resolve_lead_alerts(l.id, ARRAY['ai_job_suggestion']);
  END IF;

  -- Approval: the technician says the job is completed and it is not moved
  -- automatically (Trial, the rule not automatic in On, or after a problem).
  IF outcome = 'completed' AND NOT auto_pp AND NOT applied AND l.status IN ('scheduled', 'job_in_progress') THEN
    IF previous IS DISTINCT FROM outcome THEN
      PERFORM marshmallow_private.notify_lead(staff, l.id, 'ai_payment_suggestion', '[AI] Approval: Payment Pending',
        format('"%s" (%s): the technician says the job is completed.%s %scheck and move it to Payment Pending. Technician said: "%s"',
          l.customer_name, l.job_id, CASE WHEN after_problem THEN ' A problem was reported before it.' ELSE '' END,
          CASE WHEN c.mode = 'trial' THEN 'Trial: ' ELSE 'Approval needed: ' END, left(completed_quote, 150)), NULL);
    END IF;
  ELSIF outcome <> 'unavailable' THEN
    PERFORM marshmallow_private.resolve_lead_alerts(l.id, ARRAY['ai_payment_suggestion']);
  END IF;

  -- 20261231002800: every check is kept; the queue holds only the latest.
  INSERT INTO marshmallow_private.job_start_check_log(lead_id, generation, mode, rules_version, model, status_at_check, decision, score,
    applied, moved_to, after_problem, reason, ai_note, tech_quote, tech_quote_at, customer_quote, completed_quote, completed_quote_at,
    block_quote, block_quote_at, block_side, claims, rejected)
  VALUES (l.id, q.generation, c.mode, CASE WHEN r->>'rules_version' ~ '^[0-9]{1,6}$' THEN (r->>'rules_version')::integer END,
    left(r->>'model', 100), l.status::text, outcome, score, applied, CASE WHEN applied THEN coalesce(moved_to, 'job_in_progress') END,
    after_problem, shown, left(r->>'ai_note', 500),
    CASE WHEN tech_ok THEN left(tech_quote, 300) END, tech_at,
    CASE WHEN customer_ok THEN left(customer_quote, 300) END,
    CASE WHEN completed_ok THEN left(completed_quote, 300) END, completed_at,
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
      'moved_to', CASE WHEN applied THEN coalesce(moved_to, 'job_in_progress') END,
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
  n_days integer; auto_jip boolean; auto_pp boolean; note text;
BEGIN
  -- Technician chats are hidden from CS Admin and CS: Admin and Processor only.
  IF auth.uid() IS NULL OR who IS NULL OR who NOT IN ('admin', 'processor') THEN
    RAISE EXCEPTION 'Admin or Processor only' USING errcode = '42501'; END IF;
  IF a IS NULL OR a NOT IN ('status', 'explain', 'configure', 'approvers', 'retry', 'accept', 'reject', 'scorecard') THEN
    RAISE EXCEPTION 'Invalid action' USING errcode = '22023'; END IF;
  SELECT coalesce(full_name, 'Unknown user') INTO name FROM public.profiles WHERE id = auth.uid();
  SELECT * INTO c FROM marshmallow_private.job_start_config WHERE id;

  -- scorecard (20261231002800, Admin, read-only): how right the AI was, from the
  -- check log. A check counts when a person reviewed it, the lead's next status
  -- change judged it, or it is the lead's latest check (then 'open').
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
        -- A completion the office saw and the AI did not call 'completed'.
        count(*) FILTER (WHERE decision NOT IN ('completed', 'unavailable') AND review IS DISTINCT FROM 'accepted'
          AND outcome_status IN ('payment_pending', 'payment_requested', 'job_done', 'paid', 'partial_paid'))::int AS missed
      FROM scored
    ), jip AS (
      SELECT count(*) FILTER (WHERE decision = 'confirmed' AND verdict = 'right')::int AS right_n,
        count(*) FILTER (WHERE decision = 'confirmed' AND verdict = 'wrong')::int AS wrong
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
          'needs', 'At least 15 judged "customer confirmed" results and 0 wrong.') FROM jip)),
      'review', coalesce((SELECT jsonb_agg(t ORDER BY t.checked_at DESC) FROM (
        SELECT s.lead_id, j.job_id, s.decision, s.verdict, s.status_at_check, s.outcome_status, s.checked_at, s.reviewed_by_name, s.review_note,
          coalesce(s.completed_quote, s.customer_quote, s.tech_quote, s.block_quote) AS quote
        FROM scored s JOIN public.leads j ON j.id = s.lead_id
        WHERE s.verdict IN ('wrong', 'missed') ORDER BY s.checked_at DESC LIMIT 25) t), '[]'::jsonb))
    INTO output;
    RETURN output;
  END IF;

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
      -- 20261231002800: which moves are automatic in mode On.
      'auto_job_in_progress', c.auto_job_in_progress, 'auto_payment_pending', c.auto_payment_pending,
      -- 20261231002500: who gets the AI alerts and may accept them.
      'can_approve', auth.uid() = ANY (marshmallow_private.ai_job_approvers()),
      'approvers_default', cardinality(marshmallow_private.ai_job_approver_choice(c.approver_ids)) = 0,
      'approvers', (SELECT coalesce(jsonb_agg(jsonb_build_object('id', p.id, 'name', coalesce(p.full_name, 'Unknown user')) ORDER BY p.full_name, p.id), '[]'::jsonb)
        FROM public.profiles p WHERE p.id = ANY (marshmallow_private.ai_job_approvers())),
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
    -- 20261231002800: optional per-rule automatic moves (used in mode On only).
    IF (p_input ? 'autoJobInProgress' AND jsonb_typeof(p_input->'autoJobInProgress') <> 'boolean')
      OR (p_input ? 'autoPaymentPending' AND jsonb_typeof(p_input->'autoPaymentPending') <> 'boolean') THEN
      RAISE EXCEPTION 'Automatic moves must be true or false' USING errcode = '22023'; END IF;
    auto_jip := coalesce((p_input->>'autoJobInProgress')::boolean, c.auto_job_in_progress);
    auto_pp := coalesce((p_input->>'autoPaymentPending')::boolean, c.auto_payment_pending);
    UPDATE marshmallow_private.job_start_config SET mode = p_input->>'mode', auto_job_in_progress = auto_jip,
      auto_payment_pending = auto_pp, changed_at = clock_timestamp() WHERE id;
    INSERT INTO public.activity_logs(user_id, user_name, action, target_type, target_id, details)
      VALUES (auth.uid(), name, 'job_start_monitor_configure', 'configuration', NULL, 'Mode ' || (p_input->>'mode')
        || CASE WHEN p_input->>'mode' = 'on' THEN ' (automatic: Job in Progress ' || CASE WHEN auto_jip THEN 'yes' ELSE 'no' END
          || ', Payment Pending ' || CASE WHEN auto_pp THEN 'yes' ELSE 'no' END || ')' ELSE '' END || ': ' || reason);
    RETURN jsonb_build_object('saved', true);
  END IF;

  -- 20261231002500: Admin chooses who gets the AI alerts and may accept them.
  -- An empty list means every Admin. Only Admins and Processors can be chosen
  -- (technician chats are hidden from CS Admin and CS).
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
    -- Open AI alerts of anyone who is no longer an approver are closed.
    PERFORM marshmallow_private.close_ai_job_alerts_of_non_approvers();
    INSERT INTO public.activity_logs(user_id, user_name, action, target_type, target_id, details)
      VALUES (auth.uid(), name, 'job_start_monitor_approvers', 'configuration', NULL,
        'AI approvers: ' || coalesce((SELECT string_agg(coalesce(p.full_name, p.id::text), ', ' ORDER BY p.full_name)
          FROM public.profiles p WHERE p.id = ANY (marshmallow_private.ai_job_approvers())), 'none')
        || CASE WHEN jsonb_array_length(p_input->'approverIds') = 0 THEN ' (default: all Admins)' ELSE '' END || '. ' || reason);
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

  name := coalesce(name, 'Unknown user');
  -- reject (20261231002800): an AI approver marks the current AI result wrong, so
  -- the scorecard counts it. Changes no lead (a wrong move is put back by hand),
  -- closes this lead's AI alerts, audited.
  IF a = 'reject' THEN
    IF NOT auth.uid() = ANY (marshmallow_private.ai_job_approvers()) THEN
      RAISE EXCEPTION 'Only the AI approver can mark AI results wrong' USING errcode = '42501'; END IF;
    note := nullif(btrim(coalesce(p_input->>'note', '')), '');
    IF length(note) > 500 THEN RAISE EXCEPTION 'Keep the note under 500 characters' USING errcode = '22023'; END IF;
    IF q.state <> 'checked' OR NOT coalesce(q.result->>'decision' IN ('suggested', 'confirmed', 'completed', 'blocked'), false)
      OR q.result ? 'accepted_by' OR q.result ? 'rejected_by'
      OR (p_input ? 'generation' AND q.generation IS DISTINCT FROM (p_input->>'generation')::integer) THEN
      RAISE EXCEPTION 'The AI result changed. Refresh and review it.' USING errcode = 'PT409'; END IF;
    UPDATE marshmallow_private.job_start_queue SET result = result || jsonb_build_object('rejected_by', name, 'rejected_at', now())
      WHERE lead_id = l.id;
    UPDATE marshmallow_private.job_start_check_log SET review = 'rejected', reviewed_by = auth.uid(), reviewed_by_name = name,
        reviewed_at = clock_timestamp(), review_note = note
      WHERE id = coalesce(CASE WHEN q.result->>'log_id' ~ '^[0-9]{1,18}$' THEN (q.result->>'log_id')::bigint END,
        (SELECT x.id FROM marshmallow_private.job_start_check_log x WHERE x.lead_id = l.id ORDER BY x.checked_at DESC, x.id DESC LIMIT 1));
    PERFORM marshmallow_private.resolve_lead_alerts(l.id, ARRAY['ai_job_suggestion', 'ai_payment_suggestion', 'ai_payment_pending']);
    INSERT INTO public.activity_logs(user_id, user_name, action, target_type, target_id, details)
      VALUES (auth.uid(), name, 'job_start_monitor_reject', 'lead', l.id::text, jsonb_build_object(
        'target_name', l.job_id, 'job_id', l.job_id, 'decision', q.result->>'decision',
        'message', name || ' marked the AI result for ' || l.job_id || ' wrong' || coalesce(': ' || note, '.'))::text);
    RETURN jsonb_build_object('saved', true);
  END IF;

  -- accept: a person approves the AI result. A suggestion / customer confirmation
  -- on a Scheduled lead -> Job in Progress; the technician saying the job is
  -- completed (Trial) on a Scheduled or Job in Progress lead -> Payment Pending
  -- (20261231002300). The panel sends the generation it showed and the pop-up the
  -- target it showed ('to'); the server still requires a current, unapplied result.
  name := coalesce(name, 'Unknown user');
  -- 20261231002500: during the Trial only the AI approvers accept AI suggestions.
  -- Moving a job by hand (status dropdown) is unchanged.
  IF NOT auth.uid() = ANY (marshmallow_private.ai_job_approvers()) THEN
    RAISE EXCEPTION 'Only the AI approver can accept AI suggestions' USING errcode = '42501'; END IF;
  IF q.state <> 'checked' OR NOT coalesce(q.result->>'decision' IN ('suggested', 'confirmed', 'completed') AND NOT coalesce((q.result->>'applied')::boolean, false), false)
    OR q.result ? 'accepted_by' OR q.result ? 'rejected_by'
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
  -- 20261231002800: the person's approval is the check's review.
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
        || CASE target WHEN 'payment_pending' THEN 'Payment Pending' ELSE 'Job in Progress' END || '.')::text);
  RETURN jsonb_build_object('saved', true, 'status', target);
END $$;
REVOKE ALL ON FUNCTION public.job_start_monitor(jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.job_start_monitor(jsonb) TO authenticated;

COMMIT;
