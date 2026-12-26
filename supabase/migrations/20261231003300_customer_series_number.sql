-- Purpose: save the technician-chat "Customer #" (job series number) on the lead.
-- The office typed it into Copy Technician Message / Reminder and it was lost.
--
-- The number is a separate count per technician (Quo chats, 60 days to 2026-12-26:
-- 314 of 329 steps were +1 within one chat), so it only means something together
-- with leads.tech_number. It is cleared, and the old number audited, when the
-- technician's phone changes.
--
-- Adds to public.leads:
--   tech_series_number     1-9999, NULL = not recorded
--   tech_message_schedule  {date,start,end,at,by_name}: the saved schedule at the time
--                          the technician message was copied. A copy is not proof that
--                          the message was sent.
-- Adds suggest_tech_series(lead) and save_tech_series(...), Admin and Processor only.
-- Browser roles cannot write the two columns directly. Duplicates are reported, not
-- blocked: real chats repeat and skip numbers. The customer's schedule is never changed.
--
-- get_operator_safe_leads() lists its columns by name, so Operators do not receive these.
-- No RLS or index changes: suggestions use quo_conversations_phone_key_idx and
-- idx_quo_messages_conv_created (3.6 ms measured on production, read-only).
-- No data repair and no UPDATE of existing customer rows; old leads keep NULL.
--
-- Rollout: apply BEFORE publishing the matching CRM. The Leads list selects the new
-- columns by name and fails to load without them. Harnesses: supabase/tests/
-- 185_customer_series_number.sql (disposable Postgres only, via
-- scripts/test-customer-series-db.mjs) and 186_customer_series_number_readonly.sql.
-- Idempotent: safe to run twice.
-- Rollback: revert the CRM first, then:
--   DROP TRIGGER leads_tech_series_1_guard ON public.leads;
--   DROP TRIGGER leads_tech_series_1_guard_insert ON public.leads;
--   DROP TRIGGER leads_tech_series_2_clear ON public.leads;
--   DROP FUNCTION public.save_tech_series(uuid,integer,text,date,time,time), public.suggest_tech_series(uuid);
--   DROP FUNCTION marshmallow_private.save_tech_series(uuid,integer,text,date,time,time),
--     marshmallow_private.suggest_tech_series(uuid), marshmallow_private.tech_series_guard(),
--     marshmallow_private.tech_series_clear();
-- Keep the columns to preserve saved numbers; export them before dropping:
--   ALTER TABLE public.leads DROP COLUMN tech_series_number, DROP COLUMN tech_message_schedule;
BEGIN;
SET LOCAL lock_timeout = '5s';

ALTER TABLE public.leads ADD COLUMN IF NOT EXISTS tech_series_number integer
  CONSTRAINT leads_tech_series_number_check CHECK (tech_series_number BETWEEN 1 AND 9999);
ALTER TABLE public.leads ADD COLUMN IF NOT EXISTS tech_message_schedule jsonb;
COMMENT ON COLUMN public.leads.tech_series_number IS 'Customer # used in this technician''s chat. Counted per technician (tech_number). NULL: not recorded.';
COMMENT ON COLUMN public.leads.tech_message_schedule IS 'Saved schedule when the technician message was last copied: {date,start,end,at,by_name}. Not proof of delivery.';

-- Browser roles go through save_tech_series; SECURITY INVOKER so current_user is the caller.
CREATE OR REPLACE FUNCTION marshmallow_private.tech_series_guard()
RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
BEGIN
  IF current_user IN ('authenticated','anon') THEN
    RAISE EXCEPTION 'Save the Customer # from Copy Technician Message. Refresh this tab.' USING errcode='42501';
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION marshmallow_private.tech_series_guard() FROM PUBLIC, anon, authenticated;

-- SECURITY DEFINER only to write the audit row for callers who may edit the lead.
CREATE OR REPLACE FUNCTION marshmallow_private.tech_series_clear()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE actor text;
BEGIN
  IF marshmallow_private.schedule_phone_key(NEW.tech_number)
     IS NOT DISTINCT FROM marshmallow_private.schedule_phone_key(OLD.tech_number) THEN
    RETURN NEW; -- Same phone, different formatting.
  END IF;
  NEW.tech_series_number := NULL;
  NEW.tech_message_schedule := NULL;
  SELECT full_name INTO actor FROM public.profiles WHERE id=auth.uid();
  INSERT INTO public.activity_logs(user_id,user_name,action,target_type,target_id,details)
  VALUES (auth.uid(),coalesce(actor,'System'),'tech_series_cleared','lead',NEW.id::text,
    jsonb_build_object('target_name',NEW.job_id,'job_id',NEW.job_id,'series_number',OLD.tech_series_number)::text);
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION marshmallow_private.tech_series_clear() FROM PUBLIC, anon, authenticated;

-- Same-timing triggers run in name order: the guard sees the caller's own values,
-- then the clear step runs.
DROP TRIGGER IF EXISTS leads_tech_series_1_guard ON public.leads;
CREATE TRIGGER leads_tech_series_1_guard BEFORE UPDATE ON public.leads FOR EACH ROW
WHEN (OLD.tech_series_number IS DISTINCT FROM NEW.tech_series_number
   OR OLD.tech_message_schedule IS DISTINCT FROM NEW.tech_message_schedule)
EXECUTE FUNCTION marshmallow_private.tech_series_guard();
DROP TRIGGER IF EXISTS leads_tech_series_1_guard_insert ON public.leads;
CREATE TRIGGER leads_tech_series_1_guard_insert BEFORE INSERT ON public.leads FOR EACH ROW
WHEN (NEW.tech_series_number IS NOT NULL OR NEW.tech_message_schedule IS NOT NULL)
EXECUTE FUNCTION marshmallow_private.tech_series_guard();
DROP TRIGGER IF EXISTS leads_tech_series_2_clear ON public.leads;
CREATE TRIGGER leads_tech_series_2_clear BEFORE UPDATE ON public.leads FOR EACH ROW
WHEN (OLD.tech_series_number IS NOT NULL AND OLD.tech_number IS DISTINCT FROM NEW.tech_number)
EXECUTE FUNCTION marshmallow_private.tech_series_clear();

-- {source: saved|chat|next|none, number, used:[{number,job_id}]}. "chat" means this
-- customer's details already went to this technician under that number. "next" follows
-- the number that first appeared most recently, so one old typo cannot skew the series.
CREATE OR REPLACE FUNCTION marshmallow_private.suggest_tech_series(p_lead_id uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $$
DECLARE
  l public.leads%rowtype;
  tech text;
  customer text[];
  used jsonb;
  in_chat integer;
  latest integer;
BEGIN
  IF auth.uid() IS NULL OR NOT coalesce(public.has_role(auth.uid(),'admin'::public.app_role)
     OR public.has_role(auth.uid(),'processor'::public.app_role),false) THEN
    RAISE EXCEPTION 'Customer # access denied' USING errcode='42501';
  END IF;
  SELECT * INTO l FROM public.leads WHERE id=p_lead_id;
  IF NOT found THEN RAISE EXCEPTION 'Lead unavailable' USING errcode='42501'; END IF;
  tech := marshmallow_private.schedule_phone_key(l.tech_number);
  IF tech IS NULL THEN RETURN jsonb_build_object('source','none','number',NULL,'used','[]'::jsonb); END IF;
  customer := array_remove(ARRAY[marshmallow_private.schedule_phone_key(l.customer_phone),
    marshmallow_private.schedule_phone_key(l.customer_landline)],NULL);

  WITH chat AS (
    SELECT ((regexp_match(m.text,'\*\s*Customer\s*#?\s*-?\s*(\d{1,4})\s*\*','i'))[1])::integer AS n,
      m.created_at AS at,
      m.created_at >= l.created_at AND EXISTS (SELECT 1 FROM unnest(customer) c
        WHERE strpos(regexp_replace(m.text,'\D','','g'),c)>0) AS this_customer
    FROM public.quo_conversations q JOIN public.quo_messages m ON m.conversation_id=q.id
    WHERE marshmallow_private.schedule_phone_key(q.customer_number)=tech
      AND m.direction='outbound' AND m.text ~* '\*\s*Customer\s*#?\s*-?\s*\d{1,4}\s*\*'
  ), saved AS (
    SELECT o.tech_series_number AS n, o.job_id,
      coalesce((o.tech_message_schedule->>'at')::timestamptz,o.updated_at) AS at
    FROM public.leads o
    WHERE o.tech_series_number IS NOT NULL AND o.id<>l.id
      AND marshmallow_private.schedule_phone_key(o.tech_number)=tech
  )
  SELECT
    (SELECT c.n FROM chat c WHERE c.this_customer AND c.n>0 ORDER BY c.at DESC LIMIT 1),
    (SELECT s.n FROM (SELECT n,at FROM chat WHERE n>0 UNION ALL SELECT n,at FROM saved) s
      GROUP BY s.n ORDER BY min(s.at) DESC, s.n DESC LIMIT 1),
    coalesce((SELECT jsonb_agg(jsonb_build_object('number',s.n,'job_id',s.job_id) ORDER BY s.n) FROM saved s),'[]'::jsonb)
  INTO in_chat,latest,used;

  RETURN jsonb_build_object('used',used,
    'source',CASE WHEN l.tech_series_number IS NOT NULL THEN 'saved' WHEN in_chat IS NOT NULL THEN 'chat' ELSE 'next' END,
    'number',coalesce(l.tech_series_number,in_chat,least(coalesce(latest,0)+1,9999)));
END $$;

-- The caller passes the schedule and technician it rendered; a stale screen is refused
-- instead of recording a time the technician was not given.
CREATE OR REPLACE FUNCTION marshmallow_private.save_tech_series(
  p_lead_id uuid,p_number integer,p_tech_number text,p_date date,p_start time,p_end time)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE
  caller uuid := auth.uid();
  l public.leads%rowtype;
  tech text;
  actor text;
  sent jsonb;
  duplicates jsonb;
BEGIN
  IF caller IS NULL OR NOT coalesce(public.has_role(caller,'admin'::public.app_role)
     OR public.has_role(caller,'processor'::public.app_role),false) THEN
    RAISE EXCEPTION 'Customer # access denied' USING errcode='42501';
  END IF;
  IF p_number IS NULL OR p_number NOT BETWEEN 1 AND 9999 THEN
    RAISE EXCEPTION 'Customer # must be a number from 1 to 9999' USING errcode='22023';
  END IF;
  SELECT * INTO l FROM public.leads WHERE id=p_lead_id FOR UPDATE;
  IF NOT found THEN RAISE EXCEPTION 'Lead unavailable' USING errcode='42501'; END IF;
  tech := marshmallow_private.schedule_phone_key(l.tech_number);
  IF tech IS NULL THEN
    RAISE EXCEPTION 'Save the technician''s phone number on the lead first' USING errcode='22023';
  END IF;
  IF tech IS DISTINCT FROM marshmallow_private.schedule_phone_key(p_tech_number)
     OR (l.scheduled_date,l.scheduled_time_start::time,l.scheduled_time_end::time) IS DISTINCT FROM (p_date,p_start,p_end) THEN
    RAISE EXCEPTION 'The schedule or technician changed. Refresh the lead and copy again.' USING errcode='PT409';
  END IF;
  SELECT full_name INTO actor FROM public.profiles WHERE id=caller;
  actor := coalesce(actor,'Team member');
  sent := jsonb_build_object('date',p_date,'start',to_char(p_start,'HH24:MI'),'end',to_char(p_end,'HH24:MI'),
    'at',now(),'by_name',actor);
  UPDATE public.leads SET tech_series_number=p_number,tech_message_schedule=sent WHERE id=l.id;
  -- Copying the same number and schedule again is not a new audited change.
  IF l.tech_series_number IS DISTINCT FROM p_number
     OR (l.tech_message_schedule-'at'-'by_name') IS DISTINCT FROM (sent-'at'-'by_name') THEN
    INSERT INTO public.activity_logs(user_id,user_name,action,target_type,target_id,details)
    VALUES (caller,actor,'tech_series_saved','lead',l.id::text,
      jsonb_build_object('target_name',l.job_id,'job_id',l.job_id,'series_number',p_number,
        'previous_number',l.tech_series_number,'schedule',sent-'at'-'by_name')::text);
  END IF;
  SELECT coalesce(jsonb_agg(o.job_id ORDER BY o.created_at DESC),'[]'::jsonb) INTO duplicates
  FROM public.leads o WHERE o.tech_series_number=p_number AND o.id<>l.id
    AND marshmallow_private.schedule_phone_key(o.tech_number)=tech;
  RETURN jsonb_build_object('tech_series_number',p_number,'tech_message_schedule',sent,'duplicate_job_ids',duplicates);
END $$;

CREATE OR REPLACE FUNCTION public.suggest_tech_series(p_lead_id uuid)
RETURNS jsonb LANGUAGE sql STABLE SECURITY INVOKER SET search_path='' AS $$
  SELECT marshmallow_private.suggest_tech_series(p_lead_id);
$$;
CREATE OR REPLACE FUNCTION public.save_tech_series(
  p_lead_id uuid,p_number integer,p_tech_number text,p_date date DEFAULT NULL,p_start time DEFAULT NULL,p_end time DEFAULT NULL)
RETURNS jsonb LANGUAGE sql SECURITY INVOKER SET search_path='' AS $$
  SELECT marshmallow_private.save_tech_series(p_lead_id,p_number,p_tech_number,p_date,p_start,p_end);
$$;
REVOKE ALL ON FUNCTION marshmallow_private.suggest_tech_series(uuid), public.suggest_tech_series(uuid),
  marshmallow_private.save_tech_series(uuid,integer,text,date,time,time),
  public.save_tech_series(uuid,integer,text,date,time,time) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION marshmallow_private.suggest_tech_series(uuid), public.suggest_tech_series(uuid),
  marshmallow_private.save_tech_series(uuid,integer,text,date,time,time),
  public.save_tech_series(uuid,integer,text,date,time,time) TO authenticated;

NOTIFY pgrst, 'reload schema';
COMMIT;
