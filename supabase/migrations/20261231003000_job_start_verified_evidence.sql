-- Keep the existing job status and Trial/On rules. Bind decisions to exact Quo
-- evidence and the appointment that was checked, and approvals to that revision.
-- Apply after 20261231002900. Deploy job-start-monitor and publish CRM separately.
BEGIN;

ALTER TABLE marshmallow_private.job_start_check_log
  ADD COLUMN IF NOT EXISTS evidence jsonb NOT NULL DEFAULT '{}'::jsonb,
  ADD COLUMN IF NOT EXISTS review_token uuid,
  ADD COLUMN IF NOT EXISTS audit_verdict text CHECK (audit_verdict IN ('right', 'wrong', 'missed')),
  ADD COLUMN IF NOT EXISTS audit_by uuid,
  ADD COLUMN IF NOT EXISTS audit_at timestamptz,
  ADD COLUMN IF NOT EXISTS audit_note text,
  ADD COLUMN IF NOT EXISTS audit_target text;
CREATE UNIQUE INDEX IF NOT EXISTS job_start_check_review_token
  ON marshmallow_private.job_start_check_log (review_token) WHERE review_token IS NOT NULL;

-- Keep the tested status/notification transaction and role checks in place.
-- Move the old entry points behind private wrappers so no client can skip the
-- extra checks. Names and signatures of the public RPCs stay the same.
DO $$
BEGIN
  IF to_regprocedure('marshmallow_private.finish_job_start_check(jsonb)') IS NULL THEN
    ALTER FUNCTION public.finish_job_start_check(jsonb) SET SCHEMA marshmallow_private;
    ALTER FUNCTION public.claim_job_start_checks() SET SCHEMA marshmallow_private;
    ALTER FUNCTION public.job_start_monitor(jsonb) SET SCHEMA marshmallow_private;
    ALTER FUNCTION public.workflow_notifications(jsonb) SET SCHEMA marshmallow_private;
    ALTER FUNCTION marshmallow_private.job_start_started_wording(text) RENAME TO job_start_started_wording_v3;
  END IF;
END $$;
REVOKE ALL ON FUNCTION marshmallow_private.finish_job_start_check(jsonb), marshmallow_private.claim_job_start_checks(),
  marshmallow_private.job_start_monitor(jsonb) FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION marshmallow_private.job_start_context(l public.leads) RETURNS text
LANGUAGE sql STABLE SET search_path='' AS $$
  SELECT md5(jsonb_build_array(l.status, l.scheduled_date, l.scheduled_time_start,
    l.scheduled_time_end, l.customer_schedule_requirements, l.tech_number,
    l.customer_phone, l.address, l.city, l.customer_name, l.job_id, l.service_type)::text)
$$;
REVOKE ALL ON FUNCTION marshmallow_private.job_start_context(public.leads) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.claim_job_start_checks() RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE batch jsonb := marshmallow_private.claim_job_start_checks(); rows jsonb;
BEGIN
  IF jsonb_array_length(batch->'rows') = 0 THEN RETURN batch; END IF;
  SELECT jsonb_agg(r.item || jsonb_build_object('city',l.city, 'other_jobs',related.jobs,'job_context', CASE
    WHEN ROW(l.scheduled_date, l.scheduled_time_start, l.scheduled_time_end, l.customer_phone)
         IS NOT DISTINCT FROM ROW((r.item->>'scheduled_date')::date, (r.item->>'scheduled_time_start')::time,
           (r.item->>'scheduled_time_end')::time, r.item->>'customer_phone')
    THEN marshmallow_private.job_start_context(l) END) ORDER BY r.n)
  INTO rows
  FROM jsonb_array_elements(batch->'rows') WITH ORDINALITY AS r(item,n)
  JOIN public.leads l ON l.id = (r.item->>'lead_id')::uuid
  CROSS JOIN LATERAL (
    SELECT coalesce(jsonb_agg(o.item || jsonb_build_object('city',other.city) ORDER BY o.n),'[]'::jsonb) jobs
    FROM jsonb_array_elements(r.item->'other_jobs') WITH ORDINALITY o(item,n)
    LEFT JOIN public.leads other ON other.job_id = o.item->>'job_id'
  ) related;
  RETURN jsonb_set(batch, '{rows}', coalesce(rows, '[]'::jsonb));
END $$;
REVOKE ALL ON FUNCTION public.claim_job_start_checks() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_job_start_checks() TO service_role;

-- Return the timestamp of the exact, sourced message instead of using the latest
-- occurrence of the same words (e.g. a later "Done" about a different job).
CREATE OR REPLACE FUNCTION marshmallow_private.job_start_quote_at(l public.leads, p_side text, p_since timestamptz, p_quote text)
RETURNS timestamptz LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
  SELECT max(m.message_time)
  FROM jsonb_each(coalesce(nullif(current_setting('marshmallow.job_start_evidence', true), ''), '{}')::jsonb) AS e(claim, item)
  JOIN public.quo_messages m ON m.id = CASE
    WHEN pg_input_is_valid(e.item->>'message_id','uuid') THEN (e.item->>'message_id')::uuid END
  JOIN marshmallow_private.job_start_conversations(l) v ON v.id = m.conversation_id AND v.side = p_side
  WHERE length(btrim(coalesce(p_quote,''))) >= 2 AND btrim(p_quote) = e.item->>'quote'
    AND p_side = e.item->>'side' AND m.message_time >= p_since AND m.message_time <= now()
    AND m.message_time = CASE WHEN pg_input_is_valid(e.item->>'at','timestamptz') THEN (e.item->>'at')::timestamptz END
    AND (
      (e.item->>'via' = 'text' AND marshmallow_private.schedule_event_kind(m.quo_message_id) = 'text'
        AND m.sender = 'customer' AND lower(coalesce(m.direction,'')) IN ('incoming','inbound')
        AND strpos(m.text, btrim(p_quote)) > 0)
      OR (e.item->>'via' = 'call' AND marshmallow_private.schedule_event_kind(m.quo_message_id) = 'call_transcript'
        AND v.party_key IS NOT NULL AND EXISTS (
          SELECT 1 FROM jsonb_array_elements(marshmallow_private.schedule_dialogue(m.raw_payload, ARRAY[v.party_key])) seg
          WHERE seg->>'speaker' = 'customer' AND strpos(seg->>'content', btrim(p_quote)) > 0))
    )
$$;

CREATE OR REPLACE FUNCTION marshmallow_private.job_start_started_wording(p_text text) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path='' AS $$
  SELECT CASE
    WHEN p_text ~* '\m(almost|nearly)\M' THEN coalesce(
      p_text !~* '\m(not|never|yet|tomorrow|cancel\w*|reschedul\w*|postpon\w*|rain\w*|emergenc\w*)\M'
      AND EXISTS (
        SELECT 1 FROM regexp_split_to_table(regexp_replace(p_text, '([.!?])\s+', E'\\1\n', 'g'), '\n+') s(part)
        WHERE s.part ~* '\m(i|we|he|she|they|(the )?(tech\w*|crew|guy|team|installer|job|work|repair|installation))(''m|''re|''s| (am|is|are|was|were))? (almost|nearly) (done|finished|complete)\M'
          AND strpos(s.part, '?') = 0
          AND s.part !~* '\m(will|going to|gonna|soon|when|once|if|after|before|later)\M'), false)
    ELSE marshmallow_private.job_start_started_wording_v3(p_text)
  END
$$;
REVOKE ALL ON FUNCTION marshmallow_private.job_start_started_wording(text) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION marshmallow_private.close_job_start_approvals(p_lead uuid) RETURNS void
LANGUAGE sql SET search_path='' AS $$
  UPDATE public.notifications SET read = true, resolved_at = now()
  WHERE lead_id = p_lead AND resolved_at IS NULL
    AND kind IN ('ai_conversate_suggestion', 'ai_job_suggestion', 'ai_payment_suggestion')
$$;
REVOKE ALL ON FUNCTION marshmallow_private.close_job_start_approvals(uuid) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION marshmallow_private.job_start_alert_excerpt(p_quote text) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path='' AS $$
  SELECT CASE WHEN p_quote ~* '\m(customer (name|number|address|phone)|address|email)\s*:' OR length(p_quote) > 160
    THEN NULL
    ELSE nullif(regexp_replace(p_quote, '(\+1[ .-]?)?(\([0-9]{3}\)|[0-9]{3})[ .-]?[0-9]{3}[ .-]?[0-9]{4}\M', '[phone hidden]', 'g'), '') END
$$;
REVOKE ALL ON FUNCTION marshmallow_private.job_start_alert_excerpt(text) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.finish_job_start_check(p_input jsonb) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE
  c marshmallow_private.job_start_config; l public.leads; q marshmallow_private.job_start_queue;
  r jsonb := p_input->'result'; previous jsonb; verified jsonb; saved_result jsonb; token uuid;
  context text; alert_kind text; changed boolean; log_row marshmallow_private.job_start_check_log;
BEGIN
  -- The same lock order as the core transaction. A reschedule, reassignment,
  -- or status edit during the model call must force a new check.
  SELECT * INTO c FROM marshmallow_private.job_start_config WHERE id FOR UPDATE;
  SELECT * INTO l FROM public.leads WHERE id = (p_input->>'lead_id')::uuid FOR UPDATE;
  SELECT * INTO q FROM marshmallow_private.job_start_queue WHERE lead_id = l.id FOR UPDATE;
  IF q.lease IS NULL OR q.lease IS DISTINCT FROM (p_input->>'lease')::uuid
    OR q.generation IS DISTINCT FROM (p_input->>'generation')::integer OR q.lease_until <= now()
    OR c.mode = 'off' OR marshmallow_private.schedule_ingestion_paused()
    OR c.changed_at IS DISTINCT FROM (p_input->>'config_changed_at')::timestamptz THEN RETURN false; END IF;

  context := marshmallow_private.job_start_context(l);
  IF (p_input ? 'job_context' AND p_input->>'job_context' IS DISTINCT FROM context)
    OR EXISTS (SELECT 1 FROM marshmallow_private.job_start_conversations(l) v
      WHERE v.last_message_time > coalesce(q.seen_event_at,'-infinity'::timestamptz)) THEN
    UPDATE marshmallow_private.job_start_queue SET state = 'pending', generation = generation + 1,
      available_at = now(), lease = NULL, lease_until = NULL, attempts = 0 WHERE lead_id = l.id;
    PERFORM marshmallow_private.close_job_start_approvals(l.id);
    RETURN false;
  END IF;
  -- During a rolling deployment an older worker can report outages, but cannot
  -- create advice or move a job without the updated evidence and claim snapshot.
  IF r->>'decision' = 'checked' AND (r->>'rules_version' IS DISTINCT FROM '4' OR NOT p_input ? 'job_context') THEN
    r := jsonb_build_object('decision','unavailable','reason','Waiting for the updated AI worker. No status change.');
  END IF;
  IF r->>'decision' IS DISTINCT FROM 'checked' THEN
    RETURN marshmallow_private.finish_job_start_check(jsonb_set(p_input,'{result}',r));
  END IF;

  previous := q.result;
  verified := CASE WHEN jsonb_typeof(r->'evidence') = 'object' THEN r->'evidence' ELSE '{}'::jsonb END;
  -- Reject source-free quotes before the original SQL validation. No raw source
  -- words, IDs or model reasoning are exposed through the review token.
  changed := previous->>'job_context' IS DISTINCT FROM context OR q.result->'evidence' IS DISTINCT FROM verified;
  IF changed THEN
    PERFORM marshmallow_private.close_job_start_approvals(l.id);
    UPDATE marshmallow_private.job_start_queue SET result = result - 'decision' WHERE lead_id = l.id;
  ELSIF previous ?| ARRAY['accepted_by','rejected_by'] THEN
    UPDATE marshmallow_private.job_start_queue SET state = 'checked', lease = NULL, lease_until = NULL WHERE lead_id = l.id;
    RETURN true;
  END IF;

  PERFORM set_config('marshmallow.job_start_evidence', verified::text, true);
  IF NOT marshmallow_private.finish_job_start_check(jsonb_set(p_input,'{result}',r)) THEN
    RAISE EXCEPTION 'Job check changed before it could be saved' USING errcode = 'PT409';
  END IF;
  PERFORM set_config('marshmallow.job_start_evidence', '', true);
  SELECT jq.result INTO saved_result FROM marshmallow_private.job_start_queue jq WHERE jq.lead_id = l.id;
  SELECT * INTO log_row FROM marshmallow_private.job_start_check_log g WHERE g.id = (saved_result->>'log_id')::bigint;
  token := gen_random_uuid();
  SELECT coalesce(jsonb_object_agg(e.claim, e.item), '{}'::jsonb) INTO verified
  FROM jsonb_each(verified) AS e(claim,item)
  WHERE e.item->>'quote' = CASE e.claim
    WHEN 'tech_confirms' THEN log_row.tech_quote WHEN 'customer_confirms' THEN log_row.customer_quote
    WHEN 'tech_completed' THEN log_row.completed_quote WHEN 'work_started' THEN log_row.started_quote
    WHEN 'blocked' THEN log_row.block_quote END;
  UPDATE marshmallow_private.job_start_check_log SET evidence = verified, review_token = token WHERE id = log_row.id;
  UPDATE marshmallow_private.job_start_queue SET result = result || jsonb_build_object(
    'review_token',token,'job_context',context,'evidence',verified) WHERE lead_id = l.id;

  IF log_row.applied THEN
    UPDATE public.notifications SET entity_id = token
    WHERE lead_id = l.id AND resolved_at IS NULL AND created_at >= now()
      AND kind = CASE log_row.moved_to WHEN 'tech_conversate_cx' THEN 'ai_tech_conversate'
        WHEN 'payment_pending' THEN 'ai_payment_pending' END;
  ELSE
    alert_kind := CASE log_row.decision WHEN 'suggested' THEN 'ai_conversate_suggestion'
      WHEN 'conversation' THEN 'ai_conversate_suggestion' WHEN 'started' THEN 'ai_job_suggestion'
      WHEN 'completed' THEN 'ai_payment_suggestion' END;
    IF alert_kind IS NOT NULL THEN
      UPDATE public.notifications SET entity_id = token,
        message = l.job_id || ' · ' || CASE log_row.decision
          WHEN 'suggested' THEN 'One side reported contact.'
          WHEN 'conversation' THEN 'Both sides reported contact.'
          WHEN 'started' THEN 'Work has started.'
          ELSE 'The technician reported completion.' END
          || CASE WHEN log_row.after_problem THEN ' A problem was reported before this.' ELSE '' END
          || coalesce(' Technician: “' || marshmallow_private.job_start_alert_excerpt(CASE log_row.decision
            WHEN 'completed' THEN log_row.completed_quote
            WHEN 'started' THEN CASE WHEN log_row.started_side = 'technician' THEN log_row.started_quote END
            ELSE log_row.tech_quote END) || '”', '')
          || coalesce(' Customer: “' || marshmallow_private.job_start_alert_excerpt(CASE log_row.decision
            WHEN 'started' THEN CASE WHEN log_row.started_side = 'customer' THEN log_row.started_quote END
            WHEN 'completed' THEN NULL ELSE log_row.customer_quote END) || '”', '')
          || ' Open the job or AI review to verify the evidence.'
      WHERE lead_id = l.id AND kind = alert_kind AND resolved_at IS NULL;
    END IF;
  END IF;
  UPDATE public.notifications SET read = true, resolved_at = now()
  WHERE lead_id = l.id AND resolved_at IS NULL AND kind IS DISTINCT FROM alert_kind
    AND kind IN ('ai_conversate_suggestion','ai_job_suggestion','ai_payment_suggestion');
  RETURN true;
END $$;
REVOKE ALL ON FUNCTION public.finish_job_start_check(jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.finish_job_start_check(jsonb) TO service_role;

CREATE OR REPLACE FUNCTION marshmallow_private.supersede_job_start_on_job_change() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
BEGIN
  IF marshmallow_private.job_start_context(OLD) IS DISTINCT FROM marshmallow_private.job_start_context(NEW) THEN
    PERFORM marshmallow_private.close_job_start_approvals(NEW.id);
    -- A new appointment or technician needs a fresh read even without a Quo event.
    IF ROW(OLD.scheduled_date,OLD.scheduled_time_start,OLD.scheduled_time_end,OLD.tech_number,OLD.customer_phone)
         IS DISTINCT FROM ROW(NEW.scheduled_date,NEW.scheduled_time_start,NEW.scheduled_time_end,NEW.tech_number,NEW.customer_phone) THEN
      UPDATE marshmallow_private.job_start_queue SET generation = generation + 1, state = 'pending',
        available_at = now(), attempts = 0, lease = NULL, lease_until = NULL WHERE lead_id = NEW.id;
    END IF;
  END IF;
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION marshmallow_private.supersede_job_start_on_job_change() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS leads_supersede_job_start_review ON public.leads;
CREATE TRIGGER leads_supersede_job_start_review AFTER UPDATE OF status, scheduled_date, scheduled_time_start,
  scheduled_time_end, tech_number, customer_phone, customer_schedule_requirements, address, city, customer_name, job_id, service_type ON public.leads
  FOR EACH ROW EXECUTE FUNCTION marshmallow_private.supersede_job_start_on_job_change();

CREATE OR REPLACE FUNCTION public.job_start_monitor(p_input jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE
  action text := p_input->>'action'; caller uuid := auth.uid(); l public.leads; q marshmallow_private.job_start_queue;
  c marshmallow_private.job_start_config; result jsonb; page jsonb; note text := btrim(coalesce(p_input->>'note',''));
BEGIN
  IF action = 'status' THEN
    result := marshmallow_private.job_start_monitor(p_input);
    SELECT coalesce(jsonb_agg(CASE WHEN jsonb_typeof(x.item->'result') = 'object'
      THEN jsonb_set(x.item,'{result}',((x.item->'result') - 'ai_note' - 'job_context')
        || jsonb_build_object('audit_verdict',g.audit_verdict))
      ELSE x.item END ORDER BY x.n),'[]'::jsonb)
    INTO page FROM jsonb_array_elements(result->'rows') WITH ORDINALITY x(item,n)
    LEFT JOIN marshmallow_private.job_start_check_log g ON g.review_token = (x.item#>>'{result,review_token}')::uuid
      AND g.lead_id = (x.item->>'lead_id')::uuid;
    RETURN jsonb_set(result,'{rows}',page);
  END IF;
  IF action = 'approvers' THEN
    result := marshmallow_private.job_start_monitor(p_input);
    UPDATE public.notifications SET read = true, resolved_at = now()
    WHERE resolved_at IS NULL AND kind IN ('ai_conversate_suggestion','ai_job_suggestion','ai_payment_suggestion')
      AND NOT user_id = ANY(marshmallow_private.ai_job_approvers());
    RETURN result;
  END IF;
  IF action NOT IN ('accept','reject','retry','audit','scorecard') OR action IS NULL THEN
    RETURN marshmallow_private.job_start_monitor(p_input);
  END IF;
  IF action = 'scorecard' THEN
    result := marshmallow_private.job_start_monitor(p_input);
    RETURN result || jsonb_build_object('independent', marshmallow_private.job_start_audit_metrics((result->>'days')::integer));
  END IF;
  IF caller IS NULL OR marshmallow_private.workflow_role() IS NULL
    OR marshmallow_private.workflow_role() NOT IN ('admin','processor') THEN
    RAISE EXCEPTION 'Admin or Processor only' USING errcode = '42501';
  END IF;
  SELECT * INTO l FROM public.leads WHERE id = (p_input->>'leadId')::uuid FOR UPDATE;
  IF NOT FOUND OR NOT marshmallow_private.workflow_job_visible_to(caller,l) THEN
    RAISE EXCEPTION 'Job is not available in your scope' USING errcode = '42501';
  END IF;
  IF action = 'audit' THEN
    IF marshmallow_private.workflow_role() <> 'admin' THEN RAISE EXCEPTION 'Admin only' USING errcode = '42501'; END IF;
    IF p_input->>'verdict' IS NULL OR p_input->>'verdict' NOT IN ('right','wrong','missed')
      OR p_input->>'auditTarget' IS NULL OR p_input->>'auditTarget' NOT IN ('tech_conversate_cx','job_in_progress','payment_pending')
      OR length(note) NOT BETWEEN 5 AND 500 THEN
      RAISE EXCEPTION 'Choose a verdict and status, and add a short evidence note' USING errcode = '22023';
    END IF;
    UPDATE marshmallow_private.job_start_check_log SET audit_verdict = p_input->>'verdict',
      audit_target = p_input->>'auditTarget', audit_by = caller, audit_at = now(), audit_note = note
    WHERE lead_id = l.id AND review_token::text = p_input->>'reviewToken' AND rules_version = 4
      AND audit_at IS NULL AND reviewed_by IS DISTINCT FROM caller
      AND decision <> 'unavailable'
      AND CASE decision WHEN 'completed' THEN 'payment_pending' WHEN 'started' THEN 'job_in_progress'
        WHEN 'conversation' THEN 'tech_conversate_cx' WHEN 'suggested' THEN 'tech_conversate_cx' ELSE '' END
        IS DISTINCT FROM CASE WHEN p_input->>'verdict' = 'missed' THEN p_input->>'auditTarget' ELSE '' END
      AND (p_input->>'verdict' = 'missed' OR CASE decision WHEN 'completed' THEN 'payment_pending'
        WHEN 'started' THEN 'job_in_progress' WHEN 'conversation' THEN 'tech_conversate_cx'
        WHEN 'suggested' THEN 'tech_conversate_cx' END = p_input->>'auditTarget');
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Use a current check reviewed by a different person, or one not yet acted on.' USING errcode = 'PT409';
    END IF;
    RETURN jsonb_build_object('saved',true);
  END IF;
  IF action = 'retry' THEN
    result := marshmallow_private.job_start_monitor(p_input);
    PERFORM marshmallow_private.close_job_start_approvals(l.id);
    RETURN result;
  END IF;

  IF NOT caller = ANY (marshmallow_private.ai_job_approvers()) THEN
    RAISE EXCEPTION 'Only the AI approver can review this suggestion' USING errcode = '42501'; END IF;
  SELECT * INTO q FROM marshmallow_private.job_start_queue WHERE lead_id = l.id FOR UPDATE;
  IF q.state IS DISTINCT FROM 'checked' OR NOT q.result ? 'review_token'
    OR q.result->>'review_token' IS DISTINCT FROM p_input->>'reviewToken' THEN
    RAISE EXCEPTION 'This AI check changed. Refresh or check again before reviewing it.' USING errcode = 'PT409';
  END IF;
  IF action = 'accept' THEN
    SELECT * INTO c FROM marshmallow_private.job_start_config WHERE id;
    IF c.mode = 'off' OR NOT marshmallow_private.job_start_eligible(l,c.timezone)
      OR q.result->>'job_context' IS DISTINCT FROM marshmallow_private.job_start_context(l)
      OR EXISTS (SELECT 1 FROM marshmallow_private.job_start_conversations(l) v
        WHERE v.last_message_time > coalesce(q.seen_event_at,'-infinity'::timestamptz)) THEN
      RAISE EXCEPTION 'The job, chat, or approvals changed. Check again before moving it.' USING errcode = 'PT409';
    END IF;
  END IF;
  result := marshmallow_private.job_start_monitor(p_input);
  PERFORM marshmallow_private.close_job_start_approvals(l.id);
  RETURN result;
END $$;
REVOKE ALL ON FUNCTION public.job_start_monitor(jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.job_start_monitor(jsonb) TO authenticated;

CREATE OR REPLACE FUNCTION marshmallow_private.job_start_audit_metrics(p_days integer) RETURNS jsonb
LANGUAGE sql STABLE SET search_path='' AS $$
  WITH reviewed AS (
    SELECT DISTINCT ON (lead_id,audit_target) lead_id,audit_target,audit_verdict
    FROM marshmallow_private.job_start_check_log
    WHERE rules_version = 4 AND audit_at IS NOT NULL AND audit_by IS DISTINCT FROM reviewed_by
      AND checked_at >= now() - make_interval(days => p_days)
      AND NOT (audit_target = 'tech_conversate_cx' AND decision = 'suggested' AND audit_verdict = 'right')
    ORDER BY lead_id,audit_target,checked_at DESC,id DESC
  ), counts AS (
    SELECT t.rule, count(*) FILTER (WHERE r.audit_verdict = 'right')::int AS right_n,
      count(*) FILTER (WHERE r.audit_verdict = 'wrong')::int AS wrong,
      count(*) FILTER (WHERE r.audit_verdict = 'missed')::int AS missed
    FROM (VALUES ('tech_conversate_cx'),('job_in_progress'),('payment_pending')) t(rule)
    LEFT JOIN reviewed r ON r.audit_target = t.rule GROUP BY t.rule
  )
  SELECT jsonb_agg(to_jsonb(counts) ORDER BY rule) FROM counts
$$;
REVOKE ALL ON FUNCTION marshmallow_private.job_start_audit_metrics(integer) FROM PUBLIC, anon, authenticated;

-- Decorate only the existing 20-row history page, preserving caller RLS, search,
-- unread totals and the existing workflow-action filters. No new client read.
CREATE OR REPLACE FUNCTION marshmallow_private.job_start_inbox_resolutions(p_ids uuid[]) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
  SELECT coalesce(jsonb_object_agg(n.id, CASE
    WHEN n.resolved_at IS NULL THEN 'pending'
    WHEN g.review = 'accepted' THEN 'approved'
    WHEN g.review = 'rejected' THEN 'rejected'
    ELSE 'superseded' END), '{}'::jsonb)
  FROM public.notifications n
  LEFT JOIN marshmallow_private.job_start_check_log g ON g.review_token = n.entity_id AND g.lead_id = n.lead_id
  WHERE auth.uid() IS NOT NULL AND n.user_id = auth.uid() AND n.id = ANY(p_ids[1:20])
    AND n.kind IN ('ai_conversate_suggestion','ai_job_suggestion','ai_payment_suggestion')
$$;
REVOKE ALL ON FUNCTION marshmallow_private.job_start_inbox_resolutions(uuid[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION marshmallow_private.job_start_inbox_resolutions(uuid[]) TO authenticated;

CREATE OR REPLACE FUNCTION public.workflow_notifications(p_input jsonb) RETURNS jsonb
LANGUAGE plpgsql SET search_path='' AS $$
DECLARE payload jsonb := marshmallow_private.workflow_notifications(p_input); resolutions jsonb; page jsonb;
BEGIN
  IF p_input->>'action' <> 'list' OR NOT payload ? 'rows' THEN RETURN payload; END IF;
  SELECT marshmallow_private.job_start_inbox_resolutions(array_agg((x.item->>'id')::uuid))
    INTO resolutions FROM jsonb_array_elements(payload->'rows') x(item);
  IF resolutions = '{}'::jsonb THEN RETURN payload; END IF;
  SELECT jsonb_agg(CASE WHEN resolutions ? (x.item->>'id')
    THEN x.item || jsonb_build_object('ai_resolution',resolutions->(x.item->>'id')) ELSE x.item END ORDER BY x.n)
  INTO page FROM jsonb_array_elements(payload->'rows') WITH ORDINALITY x(item,n);
  RETURN jsonb_set(payload,'{rows}',page);
END $$;
REVOKE ALL ON FUNCTION public.workflow_notifications(jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.workflow_notifications(jsonb) TO authenticated;

-- Retire old, unbound approvals. Recheck the still-eligible jobs at the existing
-- batch/daily limits. History, lead statuses, schedules and admin settings stay.
UPDATE marshmallow_private.job_start_queue q SET state = 'pending', generation = generation + 1,
  available_at = now(), attempts = 0, lease = NULL, lease_until = NULL
FROM public.leads l, marshmallow_private.job_start_config c
WHERE l.id = q.lead_id AND q.state = 'checked' AND NOT coalesce(q.result ? 'review_token',false)
  AND marshmallow_private.job_start_eligible(l,c.timezone) AND c.mode <> 'off';
UPDATE public.notifications SET resolved_at = now(), read = true
WHERE resolved_at IS NULL AND entity_id IS NULL
  AND kind IN ('ai_conversate_suggestion','ai_job_suggestion','ai_payment_suggestion');

COMMIT;

-- Rollback (reviewed operation): temporarily stop AI checks, deploy the prior
-- worker and CRM, drop the new trigger/public wrappers, and move the four
-- private entry points back to public with their original grants. Restore
-- job_start_quote_at from 002800 and started wording from 002900; keep audit
-- history. Do not reopen unbound notifications or undo any lead transitions.
