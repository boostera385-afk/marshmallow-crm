-- =============================================================================
-- Technician Delay Alert: a waiting customer's text alerts the assigned technician
-- =============================================================================
-- PURPOSE  A customer who texts "still waiting" was answered only when someone read the
--          chat. AI now reads that text at once, turns on the job's Technician Delay Alert
--          and the technician on the job is texted through Quo, within 60 seconds.
-- WHAT     * technician_delay_alerts : one row per alert (who, why, the text, delivery).
--            One open alert per lead (unique index), so a repeated complaint is counted
--            on the open alert instead of texting again.
--          * marshmallow_private.delay_alert_queue  : customer texts waiting for AI.
--          * marshmallow_private.delay_alert_checks : what AI decided (Admin review, 60 days).
--          * marshmallow_private.delay_alert_config : Off / Trial / On and a daily text limit.
--            Starts in TRIAL: everything is recorded, nobody is texted or notified.
--          * service_role only, for the `technician-delay-alert` Edge Function:
--            claim_technician_delay_checks, finish_technician_delay_check,
--            claim_technician_delay_sends, record_technician_delay_send.
--          * signed-in users: get_technician_delay_alerts, send_technician_delay_alert,
--            resolve_technician_delay_alert, technician_delay_alert_settings (Admin).
-- RULES    SQL decides; AI only classifies. The text is a fixed template filled from the
--          saved lead. Recipient = leads.tech_number, checked again right before sending.
--          A new text needs 60 minutes since the last one and no technician reply; at most
--          3 per job in 24 hours. Before the appointment time only "nobody contacted me"
--          texts the technician; anything else goes to the office (Admin + Processor).
--          Never changes a lead's status, schedule or any other lead data.
-- ACCESS   Admin and Processor see alerts on leads they can see. CS Admin gets on/off only
--          (technician details are hidden from that role). CS and Operators: nothing.
-- QUEUE    Does not use public.quo_outbound_messages: its old pending rows must never go out.
-- HARNESS  supabase/tests/211_technician_delay_alert.sql via scripts/test-technician-delay-db.mjs
-- ORDER    Apply this, deploy the function, publish the CRM. Idempotent.
-- ROLLBACK bottom of this file. To stop at once: set the mode to Off in Settings.
-- =============================================================================
BEGIN;
SET LOCAL lock_timeout = '5s';

-- 1. Tables -------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.technician_delay_alerts (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  lead_id           uuid NOT NULL REFERENCES public.leads(id) ON DELETE CASCADE,
  source            text NOT NULL DEFAULT 'ai',
  reason            text NOT NULL,
  status            text NOT NULL,
  -- Why the office has to act, or why a text failed. Plain words for staff.
  note              text,
  -- The customer's own saved text.
  quote             text,
  complaint_at      timestamptz,
  last_complaint_at timestamptz,
  complaint_count   integer NOT NULL DEFAULT 1,
  tech_name         text,
  tech_key          text,
  scheduled_date    date,
  from_line         text,
  body              text,
  quo_message_id    text,
  attempts          integer NOT NULL DEFAULT 0,
  next_attempt_at   timestamptz NOT NULL DEFAULT now(),
  created_by        uuid,
  created_at        timestamptz NOT NULL DEFAULT now(),
  sending_at        timestamptz,
  sent_at           timestamptz,
  delivered_at      timestamptz,
  closed_at         timestamptz,
  closed_reason     text,
  closed_by         uuid,
  updated_at        timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT technician_delay_alert_source CHECK (source IN ('ai', 'manual')),
  CONSTRAINT technician_delay_alert_reason CHECK (reason IN ('late', 'no_show', 'no_contact', 'manual')),
  CONSTRAINT technician_delay_alert_status CHECK (status IN
    ('queued', 'sending', 'sent', 'delivered', 'failed', 'unknown', 'office', 'trial'))
);
COMMENT ON TABLE public.technician_delay_alerts IS
  'Technician Delay Alerts. Written only by the technician_delay functions; never by clients.';
CREATE UNIQUE INDEX IF NOT EXISTS technician_delay_alerts_one_open
  ON public.technician_delay_alerts (lead_id) WHERE closed_at IS NULL;
CREATE INDEX IF NOT EXISTS technician_delay_alerts_lead_idx
  ON public.technician_delay_alerts (lead_id, created_at DESC);
CREATE INDEX IF NOT EXISTS technician_delay_alerts_moving_idx
  ON public.technician_delay_alerts (status, next_attempt_at) WHERE status IN ('queued', 'sending');
CREATE INDEX IF NOT EXISTS technician_delay_alerts_created_idx
  ON public.technician_delay_alerts (created_at);
CREATE UNIQUE INDEX IF NOT EXISTS technician_delay_alerts_quo_idx
  ON public.technician_delay_alerts (quo_message_id) WHERE quo_message_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS marshmallow_private.delay_alert_queue (
  lead_id       uuid PRIMARY KEY REFERENCES public.leads(id) ON DELETE CASCADE,
  message_at    timestamptz NOT NULL,
  read_through  timestamptz,
  -- The customer has more than one job this text could be about: never guess.
  ambiguous     boolean NOT NULL DEFAULT false,
  claim         uuid,
  claimed_at    timestamptz,
  attempts      integer NOT NULL DEFAULT 0,
  late_notified boolean NOT NULL DEFAULT false
);
CREATE INDEX IF NOT EXISTS delay_alert_queue_waiting_idx ON marshmallow_private.delay_alert_queue (message_at)
  WHERE read_through IS NULL OR message_at > read_through;

CREATE TABLE IF NOT EXISTS marshmallow_private.delay_alert_checks (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  lead_id      uuid NOT NULL REFERENCES public.leads(id) ON DELETE CASCADE,
  mode         text NOT NULL,
  decision     text NOT NULL,
  action       text NOT NULL,
  quote        text,
  complaint_at timestamptz,
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS delay_alert_checks_created_idx ON marshmallow_private.delay_alert_checks (created_at DESC);

CREATE TABLE IF NOT EXISTS marshmallow_private.delay_alert_config (
  id          boolean PRIMARY KEY DEFAULT true CHECK (id),
  mode        text NOT NULL DEFAULT 'trial' CHECK (mode IN ('off', 'trial', 'on')),
  daily_limit integer NOT NULL DEFAULT 50 CHECK (daily_limit BETWEEN 1 AND 500),
  -- Used when the customer's state is not known.
  timezone    text NOT NULL DEFAULT 'America/New_York',
  changed_by  uuid,
  changed_at  timestamptz NOT NULL DEFAULT now()
);
INSERT INTO marshmallow_private.delay_alert_config (id) VALUES (true) ON CONFLICT DO NOTHING;
ALTER TABLE marshmallow_private.delay_alert_queue ENABLE ROW LEVEL SECURITY;
ALTER TABLE marshmallow_private.delay_alert_checks ENABLE ROW LEVEL SECURITY;
ALTER TABLE marshmallow_private.delay_alert_config ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON marshmallow_private.delay_alert_queue, marshmallow_private.delay_alert_checks,
  marshmallow_private.delay_alert_config FROM PUBLIC, anon, authenticated;

ALTER TABLE public.technician_delay_alerts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.technician_delay_alerts FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.technician_delay_alerts TO authenticated;
GRANT ALL ON public.technician_delay_alerts TO service_role;
DROP POLICY IF EXISTS "Admin and Processor read delay alerts of visible leads" ON public.technician_delay_alerts;
CREATE POLICY "Admin and Processor read delay alerts of visible leads"
  ON public.technician_delay_alerts FOR SELECT TO authenticated
  USING ((SELECT marshmallow_private.caller_role()) IN ('admin', 'processor')
    AND EXISTS (SELECT 1 FROM public.leads l WHERE l.id = technician_delay_alerts.lead_id));

-- 2. Helpers ------------------------------------------------------------------
-- The customer's time zone, from the state field or the "ST 12345" in the address.
-- A state with two zones uses the one most of its people live in.
CREATE OR REPLACE FUNCTION marshmallow_private.delay_alert_timezone(l public.leads)
RETURNS text LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT CASE
    WHEN s IN ('CT','DC','DE','FL','GA','IN','KY','MA','MD','ME','MI','NC','NH','NJ','NY','OH','PA','RI','SC','VA','VT','WV') THEN 'America/New_York'
    WHEN s IN ('AL','AR','IA','IL','KS','LA','MN','MO','MS','ND','NE','OK','SD','TN','TX','WI') THEN 'America/Chicago'
    WHEN s IN ('CO','ID','MT','NM','UT','WY') THEN 'America/Denver'
    WHEN s = 'AZ' THEN 'America/Phoenix'
    WHEN s IN ('CA','NV','OR','WA') THEN 'America/Los_Angeles'
    WHEN s = 'AK' THEN 'America/Anchorage'
    WHEN s = 'HI' THEN 'Pacific/Honolulu'
  END
  FROM (SELECT upper(coalesce(
    (regexp_match(btrim(coalesce(l.state, '')), '^([A-Za-z]{2})$'))[1],
    (regexp_match(coalesce(l.address, ''), '\m([A-Z]{2})\M[ ,]+[0-9]{5}'))[1])) AS s) x
$$;

-- An active job on its appointment day (customer's time) or up to p_days_after days later,
-- with a technician phone that is not the customer's.
CREATE OR REPLACE FUNCTION marshmallow_private.delay_alert_eligible(l public.leads, p_tz text, p_days_after integer DEFAULT 1)
RETURNS boolean LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT coalesce(l.status::text IN ('scheduled', 'tech_conversate_cx', 'job_in_progress')
    AND marshmallow_private.schedule_phone_key(l.tech_number) IS NOT NULL
    AND marshmallow_private.schedule_phone_key(l.tech_number) IS DISTINCT FROM marshmallow_private.schedule_phone_key(l.customer_phone)
    AND (now() AT TIME ZONE coalesce(marshmallow_private.delay_alert_timezone(l), p_tz))::date
        BETWEEN l.scheduled_date AND l.scheduled_date + p_days_after, false)
$$;

CREATE OR REPLACE FUNCTION marshmallow_private.delay_alert_started(l public.leads, p_tz text)
RETURNS boolean LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT coalesce((l.scheduled_date + coalesce(l.scheduled_time_start, time '00:00'))
    <= (now() AT TIME ZONE coalesce(marshmallow_private.delay_alert_timezone(l), p_tz)), false)
$$;

-- The technician's message, word for word as requested. Lines we have no value for are left out.
CREATE OR REPLACE FUNCTION marshmallow_private.delay_alert_body(l public.leads)
RETURNS text LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT 'Hi ' || coalesce(nullif(btrim(l.tech_name), ''), 'there') || E',\n\n'
    || 'The customer is still waiting for you. Kindly call or text the customer and provide an update on your estimated arrival time (ETA).'
    || E'\n\n'
    || concat_ws(E'\n',
      'Customer #' || l.tech_series_number,
      'Customer Name: ' || left(nullif(btrim(regexp_replace(l.customer_name, '\s+', ' ', 'g')), ''), 120),
      'Customer Number: ' || nullif(btrim(l.customer_phone), ''),
      'Customer Address: ' || left(nullif(CASE WHEN l.address ~ '[0-9]{5}(-[0-9]{4})?\s*(,?\s*(USA|United States))?\s*$'
        THEN btrim(regexp_replace(l.address, '\s+', ' ', 'g'))
        ELSE concat_ws(', ', nullif(btrim(regexp_replace(l.address, '\s+', ' ', 'g')), ''), nullif(btrim(l.city), ''),
          nullif(concat_ws(' ', nullif(btrim(l.state), ''), nullif(btrim(l.zip_code), '')), '')) END, ''), 400))
$$;

-- The Quo line already used with this technician, else the Technicians Communications line.
CREATE OR REPLACE FUNCTION marshmallow_private.delay_alert_line(p_tech_key text)
RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT coalesce(
    (SELECT n.quo_phone_number_id FROM public.quo_conversations c JOIN public.quo_phone_numbers n ON n.id = c.number_id
      WHERE marshmallow_private.schedule_phone_key(c.customer_number) = p_tech_key
        AND n.quo_phone_number_id LIKE 'PN%' AND n.active IS NOT FALSE
      ORDER BY c.last_message_at DESC NULLS LAST LIMIT 1),
    (SELECT n.quo_phone_number_id FROM public.quo_phone_numbers n
      WHERE marshmallow_private.schedule_phone_key(n.number) = '7475887812'
        AND n.quo_phone_number_id LIKE 'PN%' AND n.active IS NOT FALSE LIMIT 1))
$$;

-- First time the technician texted or called us back after p_since.
CREATE OR REPLACE FUNCTION marshmallow_private.delay_alert_tech_reply(p_tech_key text, p_since timestamptz)
RETURNS timestamptz LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT min(m.message_time) FROM public.quo_conversations c JOIN public.quo_messages m ON m.conversation_id = c.id
   WHERE marshmallow_private.schedule_phone_key(c.customer_number) = p_tech_key AND m.message_time > p_since
     AND marshmallow_private.quo_contact_direction(m.direction, m.sender) = 'in'
$$;

-- Problems go to every Admin, and to Processors who can see the job.
CREATE OR REPLACE FUNCTION marshmallow_private.delay_alert_notify(l public.leads, p_alert uuid, p_message text)
RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path = '' AS $$
  INSERT INTO public.notifications (user_id, title, message, lead_id, kind, entity_id)
  SELECT DISTINCT r.user_id, 'Technician Delay Alert', p_message, l.id, 'technician_delay_alert', p_alert
    FROM public.user_roles r
   WHERE r.role::text IN ('admin', 'processor') AND marshmallow_private.workflow_job_visible_to(r.user_id, l)
$$;

CREATE OR REPLACE FUNCTION marshmallow_private.delay_alert_log(
  l public.leads, p_alert uuid, p_action text, p_message text, p_user uuid DEFAULT NULL)
RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path = '' AS $$
  INSERT INTO public.activity_logs (user_id, user_name, action, target_type, target_id, details)
  VALUES (p_user, coalesce((SELECT full_name FROM public.profiles WHERE id = p_user), 'AI Technician Delay Alert'), p_action, 'lead', l.id::text,
    jsonb_build_object('job_id', l.job_id, 'target_name', l.job_id, 'alert_id', p_alert, 'message', p_message)::text)
$$;

CREATE OR REPLACE FUNCTION marshmallow_private.delay_alert_close(p_alert uuid, p_reason text, p_user uuid DEFAULT NULL)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  UPDATE public.technician_delay_alerts SET closed_at = now(), closed_reason = p_reason, closed_by = p_user, updated_at = now()
   WHERE id = p_alert AND closed_at IS NULL;
  UPDATE public.notifications SET read = true
   WHERE kind = 'technician_delay_alert' AND entity_id = p_alert AND read = false;
END $$;

-- Call the Edge Function now. pg_net sends it when the current transaction commits.
CREATE OR REPLACE FUNCTION marshmallow_private.delay_alert_dispatch()
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_url text; v_key text; v_secret text;
BEGIN
  SELECT decrypted_secret INTO v_url FROM vault.decrypted_secrets WHERE name = 'project_url' LIMIT 1;
  SELECT decrypted_secret INTO v_key FROM vault.decrypted_secrets WHERE name = 'publishable_key' LIMIT 1;
  SELECT CASE jsonb_typeof(value) WHEN 'array' THEN value ->> 0 WHEN 'string' THEN value #>> '{}' WHEN 'object' THEN value ->> 'secret' END
    INTO v_secret FROM public.quo_ai_settings WHERE key = 'cron_secret' LIMIT 1;
  IF coalesce(v_url, '') = '' OR coalesce(v_key, '') = '' OR coalesce(v_secret, '') = '' THEN
    RAISE WARNING 'Technician delay alert not invoked: project_url, publishable_key or cron_secret is missing';
    RETURN;
  END IF;
  PERFORM net.http_post(
    url := rtrim(v_url, '/') || '/functions/v1/technician-delay-alert',
    headers := jsonb_build_object('Content-Type', 'application/json', 'apikey', v_key, 'x-cron-secret', v_secret),
    body := '{}'::jsonb, timeout_milliseconds := 55000);
END $$;

-- 3. A new customer text --------------------------------------------------------
-- The chat can still be linked to the customer's older lead, so the job is found by the
-- customer's phone as well. A failure here must never block Quo ingestion.
CREATE OR REPLACE FUNCTION marshmallow_private.trg_delay_alert_enqueue()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE cfg marshmallow_private.delay_alert_config; phone text; job uuid; jobs integer;
BEGIN
  SELECT * INTO cfg FROM marshmallow_private.delay_alert_config;
  IF cfg.mode IS NULL OR cfg.mode = 'off' THEN RETURN NULL; END IF;
  SELECT marshmallow_private.schedule_phone_key(customer_number) INTO phone FROM public.quo_conversations WHERE id = NEW.conversation_id;
  SELECT (array_agg(l.id ORDER BY l.scheduled_date DESC, l.created_at DESC))[1], count(*) INTO job, jobs
    FROM public.leads l
   WHERE (l.id = NEW.lead_id OR marshmallow_private.schedule_phone_key(l.customer_phone) = phone)
     AND phone IS DISTINCT FROM marshmallow_private.schedule_phone_key(l.tech_number)
     AND marshmallow_private.delay_alert_eligible(l, cfg.timezone);
  IF job IS NULL THEN RETURN NULL; END IF;
  INSERT INTO marshmallow_private.delay_alert_queue AS q (lead_id, message_at, ambiguous) VALUES (job, NEW.occurred_at, jobs > 1)
  ON CONFLICT (lead_id) DO UPDATE SET message_at = excluded.message_at, ambiguous = excluded.ambiguous, attempts = 0, late_notified = false
    WHERE excluded.message_at > q.message_at;
  IF FOUND THEN PERFORM marshmallow_private.delay_alert_dispatch(); END IF;
  RETURN NULL;
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'technician delay check not queued: %', SQLSTATE;
  RETURN NULL;
END $$;
DROP TRIGGER IF EXISTS technician_delay_enqueue ON public.lead_contact_events;
CREATE TRIGGER technician_delay_enqueue
  AFTER INSERT ON public.lead_contact_events
  FOR EACH ROW
  WHEN (NEW.kind = 'msg' AND NEW.direction = 'in' AND NEW.occurred_at > now() - interval '10 minutes')
  EXECUTE FUNCTION marshmallow_private.trg_delay_alert_enqueue();

-- 4. For the Edge Function ------------------------------------------------------
-- Texts to read, oldest first. Phones and addresses are not included. A claim lasts
-- 25 seconds and a text is tried 3 times.
CREATE OR REPLACE FUNCTION public.claim_technician_delay_checks(p_limit integer DEFAULT 5)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE cfg marshmallow_private.delay_alert_config; item record; l public.leads; tz text; texts jsonb; token uuid; result jsonb := '[]'::jsonb;
BEGIN
  SELECT * INTO cfg FROM marshmallow_private.delay_alert_config;
  IF cfg.mode IS NULL OR cfg.mode = 'off' OR marshmallow_private.schedule_ingestion_paused() THEN RETURN result; END IF;
  FOR item IN
    SELECT q.* FROM marshmallow_private.delay_alert_queue q
     WHERE (q.read_through IS NULL OR q.message_at > q.read_through) AND q.message_at > now() - interval '10 minutes'
       AND q.attempts < 3 AND (q.claimed_at IS NULL OR q.claimed_at < now() - interval '25 seconds')
     ORDER BY q.message_at LIMIT least(greatest(coalesce(p_limit, 5), 1), 10) FOR UPDATE SKIP LOCKED
  LOOP
    SELECT * INTO l FROM public.leads WHERE id = item.lead_id;
    SELECT jsonb_agg(jsonb_build_object('id', t.id, 'side', t.side, 'text', t.body, 'at', t.at) ORDER BY t.at, t.id) INTO texts
      FROM (
        SELECT m.id, CASE marshmallow_private.quo_contact_direction(m.direction, m.sender) WHEN 'in' THEN 'customer' ELSE 'team' END AS side,
               left(btrim(m.text), 800) AS body, m.message_time AS at
          FROM public.quo_conversations c JOIN public.quo_messages m ON m.conversation_id = c.id
         WHERE (c.linked_lead_id = l.id OR marshmallow_private.schedule_phone_key(c.customer_number) = marshmallow_private.schedule_phone_key(l.customer_phone))
           AND marshmallow_private.schedule_phone_key(c.customer_number) IS DISTINCT FROM marshmallow_private.schedule_phone_key(l.tech_number)
           AND NOT marshmallow_private.quo_contact_is_call(m.quo_message_id, m.status)
           AND btrim(coalesce(m.text, '')) <> '' AND m.message_time > now() - interval '3 days'
         ORDER BY m.message_time DESC LIMIT 15) t;
    IF NOT marshmallow_private.delay_alert_eligible(l, cfg.timezone) OR texts IS NULL OR NOT texts @> '[{"side":"customer"}]'::jsonb THEN
      UPDATE marshmallow_private.delay_alert_queue SET read_through = item.message_at, claimed_at = NULL, claim = NULL WHERE lead_id = item.lead_id;
      CONTINUE;
    END IF;
    tz := coalesce(marshmallow_private.delay_alert_timezone(l), cfg.timezone);
    token := gen_random_uuid();
    UPDATE marshmallow_private.delay_alert_queue SET claim = token, claimed_at = now(), attempts = attempts + 1 WHERE lead_id = item.lead_id;
    result := result || jsonb_build_object('lead_id', l.id, 'claim', token, 'message_at', item.message_at,
      'appointment', concat_ws(' ', l.scheduled_date, l.scheduled_time_start, CASE WHEN l.scheduled_time_end IS NOT NULL THEN 'to ' || l.scheduled_time_end END),
      'now_local', to_char(now() AT TIME ZONE tz, 'YYYY-MM-DD HH24:MI'), 'messages', texts);
  END LOOP;
  RETURN result;
END $$;

-- Decides what one AI answer means. p_decision NULL: the AI call failed.
CREATE OR REPLACE FUNCTION public.finish_technician_delay_check(
  p_lead_id uuid, p_claim uuid, p_message_at timestamptz, p_decision text, p_message_id uuid DEFAULT NULL)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  cfg marshmallow_private.delay_alert_config; q marshmallow_private.delay_alert_queue; l public.leads;
  msg_body text; msg_at timestamptz; open_alert public.technician_delay_alerts; last_text public.technician_delay_alerts;
  key text; line text; act text; why text; replied timestamptz; alert_id uuid; same boolean;
BEGIN
  IF p_decision IS NOT NULL AND p_decision NOT IN ('late', 'no_show', 'no_contact', 'none', 'unclear') THEN
    RAISE EXCEPTION 'Unknown decision.' USING ERRCODE = '22023';
  END IF;
  SELECT * INTO q FROM marshmallow_private.delay_alert_queue WHERE lead_id = p_lead_id FOR UPDATE;
  IF NOT FOUND OR q.claim IS DISTINCT FROM p_claim OR p_claim IS NULL THEN RETURN 'stale'; END IF;
  SELECT * INTO cfg FROM marshmallow_private.delay_alert_config;
  -- Serializes with a manual press for the same job.
  SELECT * INTO l FROM public.leads WHERE id = p_lead_id FOR UPDATE;

  IF p_decision IS NULL THEN
    -- Free the claim: the sweep tries again in seconds, and tells the office when it cannot.
    UPDATE marshmallow_private.delay_alert_queue SET claim = NULL, claimed_at = NULL WHERE lead_id = p_lead_id;
    RETURN 'retry';
  END IF;
  UPDATE marshmallow_private.delay_alert_queue SET read_through = p_message_at, claim = NULL, claimed_at = NULL,
    attempts = CASE WHEN message_at > p_message_at THEN 0 ELSE attempts END WHERE lead_id = p_lead_id;
  DELETE FROM marshmallow_private.delay_alert_checks WHERE created_at < now() - interval '60 days';

  IF p_decision IN ('late', 'no_show', 'no_contact') THEN
    -- The complaint must be the customer's own saved text, and a new one.
    SELECT left(btrim(m.text), 300), m.message_time INTO msg_body, msg_at
      FROM public.quo_messages m JOIN public.quo_conversations c ON c.id = m.conversation_id
     WHERE m.id = p_message_id AND marshmallow_private.quo_contact_direction(m.direction, m.sender) = 'in'
       AND (c.linked_lead_id = l.id OR marshmallow_private.schedule_phone_key(c.customer_number) = marshmallow_private.schedule_phone_key(l.customer_phone))
       AND marshmallow_private.schedule_phone_key(c.customer_number) IS DISTINCT FROM marshmallow_private.schedule_phone_key(l.tech_number)
       AND m.message_time BETWEEN p_message_at - interval '15 minutes' AND p_message_at + interval '15 minutes';
    IF NOT FOUND THEN act := 'no_evidence';
    ELSIF cfg.mode = 'off' THEN act := 'switched_off';
    ELSIF NOT marshmallow_private.delay_alert_eligible(l, cfg.timezone) THEN act := 'job_changed';
    END IF;
  ELSE act := 'no_delay';
  END IF;

  IF act IS NULL THEN
    key := marshmallow_private.schedule_phone_key(l.tech_number);
    SELECT * INTO open_alert FROM public.technician_delay_alerts a WHERE a.lead_id = l.id AND a.closed_at IS NULL;
    IF open_alert.id IS NOT NULL AND (open_alert.tech_key IS DISTINCT FROM key OR open_alert.scheduled_date IS DISTINCT FROM l.scheduled_date) THEN
      PERFORM marshmallow_private.delay_alert_close(open_alert.id, 'job_changed');
      open_alert := NULL;
    END IF;
    -- The last alert that texted (or may have texted) this technician about this job. Trial
    -- rows count only in Trial, so switching On starts clean.
    SELECT * INTO last_text FROM public.technician_delay_alerts a
     WHERE a.lead_id = l.id AND a.tech_key = key AND a.created_at > now() - interval '24 hours'
       AND (a.status IN ('queued', 'sending', 'sent', 'delivered', 'unknown', 'failed') OR (cfg.mode = 'trial' AND a.status = 'trial'))
     ORDER BY a.created_at DESC LIMIT 1;
    replied := CASE WHEN last_text.id IS NOT NULL THEN marshmallow_private.delay_alert_tech_reply(key, coalesce(last_text.sent_at, last_text.created_at)) END;

    IF last_text.id IS NOT NULL AND last_text.created_at > now() - interval '60 minutes' THEN
      why := CASE WHEN last_text.closed_at IS NOT NULL AND last_text.status <> 'trial'
        THEN CASE WHEN last_text.status = 'failed' THEN 'The customer complained again and the last delay text did not go out. Please call the technician.'
          ELSE 'The customer complained again, but the technician was already texted less than an hour ago.' END END;
      act := CASE WHEN why IS NULL THEN 'repeat' ELSE 'office' END;
    ELSIF q.ambiguous THEN why := 'The customer has more than one job today. Check which technician they are waiting for.';
    ELSIF replied IS NOT NULL THEN why := 'The technician replied after the last alert, but the customer says they are still waiting.';
    ELSIF NOT marshmallow_private.delay_alert_started(l, cfg.timezone) AND p_decision <> 'no_contact' THEN
      why := 'The customer is asking before the appointment time, so the technician was not texted.';
    ELSIF (SELECT count(*) FROM public.technician_delay_alerts a WHERE a.lead_id = l.id AND a.created_at > now() - interval '24 hours'
             AND (a.status NOT IN ('office', 'trial') OR (cfg.mode = 'trial' AND a.status = 'trial'))) >= 3 THEN
      why := 'This job already had 3 alerts in 24 hours. Please call the technician.';
    ELSIF (SELECT count(*) FROM public.technician_delay_alerts a WHERE a.created_at > now() - interval '24 hours'
             AND a.status NOT IN ('office', 'trial')) >= cfg.daily_limit THEN
      why := 'The daily limit of automatic texts was reached.';
    ELSE
      line := marshmallow_private.delay_alert_line(key);
      IF line IS NULL THEN why := 'No Quo line was found for this technician.'; END IF;
    END IF;
    act := coalesce(act, CASE WHEN why IS NULL THEN 'send' ELSE 'office' END);

    -- The office already knows about this same problem: count it, do not notify again within the hour.
    same := act = 'office' AND open_alert.status = 'office' AND open_alert.created_at > now() - interval '60 minutes';
    IF act = 'repeat' OR same THEN
      UPDATE public.technician_delay_alerts SET complaint_count = complaint_count + 1, last_complaint_at = msg_at, updated_at = now()
       WHERE id = coalesce(open_alert.id, last_text.id);
      act := 'repeat';
    ELSIF cfg.mode = 'trial' THEN
      INSERT INTO public.technician_delay_alerts (lead_id, reason, status, note, quote, complaint_at, last_complaint_at, tech_name, tech_key,
        scheduled_date, from_line, body, closed_at, closed_reason)
      VALUES (l.id, p_decision, CASE act WHEN 'send' THEN 'trial' ELSE 'office' END, coalesce(why, 'Trial: this text was not sent.'), msg_body, msg_at, msg_at,
        l.tech_name, key, l.scheduled_date, line, CASE act WHEN 'send' THEN marshmallow_private.delay_alert_body(l) END, now(), 'trial');
      act := 'trial_' || act;
    ELSE
      IF open_alert.id IS NOT NULL THEN PERFORM marshmallow_private.delay_alert_close(open_alert.id, 'new_alert'); END IF;
      INSERT INTO public.technician_delay_alerts (lead_id, reason, status, note, quote, complaint_at, last_complaint_at, tech_name, tech_key,
        scheduled_date, from_line, body)
      VALUES (l.id, p_decision, CASE act WHEN 'send' THEN 'queued' ELSE 'office' END, why, msg_body, msg_at, msg_at,
        l.tech_name, key, l.scheduled_date, line, CASE act WHEN 'send' THEN marshmallow_private.delay_alert_body(l) END)
      RETURNING id INTO alert_id;
      PERFORM marshmallow_private.delay_alert_log(l, alert_id, 'technician_delay_alert_on',
        'AI turned on the Technician Delay Alert. Customer wrote: "' || msg_body || '"' || coalesce(' ' || why, ''));
      IF act = 'office' THEN PERFORM marshmallow_private.delay_alert_notify(l, alert_id, why || ' Customer wrote: "' || msg_body || '"'); END IF;
    END IF;
  END IF;

  INSERT INTO marshmallow_private.delay_alert_checks (lead_id, mode, decision, action, quote, complaint_at)
  VALUES (l.id, cfg.mode, p_decision, act, msg_body, p_message_at);
  RETURN act;
END $$;

-- Texts to send now. The lead is read again: a job that moved on, or a technician who was
-- changed, is never texted. A row is handed out once; only an explicit retry repeats it.
CREATE OR REPLACE FUNCTION public.claim_technician_delay_sends(p_limit integer DEFAULT 5)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE cfg marshmallow_private.delay_alert_config; a public.technician_delay_alerts; l public.leads; result jsonb := '[]'::jsonb;
BEGIN
  SELECT * INTO cfg FROM marshmallow_private.delay_alert_config;
  FOR a IN SELECT * FROM public.technician_delay_alerts WHERE status = 'queued' AND next_attempt_at <= now()
    ORDER BY created_at LIMIT least(greatest(coalesce(p_limit, 5), 1), 10) FOR UPDATE SKIP LOCKED
  LOOP
    SELECT * INTO l FROM public.leads WHERE id = a.lead_id;
    IF a.closed_at IS NOT NULL OR cfg.mode IS DISTINCT FROM 'on'
       OR NOT marshmallow_private.delay_alert_eligible(l, cfg.timezone, CASE a.source WHEN 'manual' THEN 7 ELSE 1 END)
       OR marshmallow_private.schedule_phone_key(l.tech_number) IS DISTINCT FROM a.tech_key OR l.scheduled_date IS DISTINCT FROM a.scheduled_date THEN
      UPDATE public.technician_delay_alerts SET status = 'failed', note = 'Not sent: the job changed or the alert was switched off.', updated_at = now() WHERE id = a.id;
      PERFORM marshmallow_private.delay_alert_close(a.id, 'job_changed');
      CONTINUE;
    END IF;
    IF a.created_at < now() - interval '10 minutes' THEN
      UPDATE public.technician_delay_alerts SET status = 'failed', note = 'Not sent in time. Please contact the technician.', updated_at = now() WHERE id = a.id;
      PERFORM marshmallow_private.delay_alert_notify(l, a.id, 'The delay text was not sent in time. Please contact the technician.');
      CONTINUE;
    END IF;
    UPDATE public.technician_delay_alerts SET status = 'sending', attempts = attempts + 1, sending_at = now(), updated_at = now() WHERE id = a.id;
    result := result || jsonb_build_object('alert_id', a.id, 'to', '+1' || a.tech_key, 'from', a.from_line, 'body', a.body);
  END LOOP;
  RETURN result;
END $$;

-- accepted: Quo took the text. retry: Quo clearly refused it for now. failed: refused for good.
-- unknown: no clear answer, so it may have gone out; never sent again by itself.
CREATE OR REPLACE FUNCTION public.record_technician_delay_send(
  p_alert_id uuid, p_outcome text, p_quo_message_id text DEFAULT NULL, p_note text DEFAULT NULL)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE a public.technician_delay_alerts; l public.leads; seen text; next_status text;
BEGIN
  IF p_outcome NOT IN ('accepted', 'retry', 'failed', 'unknown') THEN RAISE EXCEPTION 'Unknown outcome.' USING ERRCODE = '22023'; END IF;
  SELECT * INTO a FROM public.technician_delay_alerts WHERE id = p_alert_id FOR UPDATE;
  -- The delivery webhook, or the sweep, can be first.
  IF NOT FOUND OR a.status NOT IN ('sending', 'unknown') THEN RETURN 'stale'; END IF;
  SELECT * INTO l FROM public.leads WHERE id = a.lead_id;
  IF p_outcome = 'accepted' THEN
    SELECT m.status INTO seen FROM public.quo_messages m WHERE m.quo_message_id = p_quo_message_id;
    next_status := CASE WHEN seen = 'delivered' THEN 'delivered' WHEN seen IN ('undelivered', 'failed') THEN 'failed' ELSE 'sent' END;
    UPDATE public.technician_delay_alerts SET status = next_status, quo_message_id = p_quo_message_id, sent_at = now(),
      delivered_at = CASE WHEN next_status = 'delivered' THEN now() END,
      note = CASE WHEN next_status = 'failed' THEN 'The phone carrier did not deliver the text.' END, updated_at = now() WHERE id = a.id;
    PERFORM marshmallow_private.delay_alert_log(l, a.id, 'technician_delay_alert_sent',
      'Delay text sent to ' || coalesce(a.tech_name, 'the technician')
      || coalesce(' ' || round(extract(epoch FROM now() - a.complaint_at))::text || ' seconds after the customer''s text', '') || '.', a.created_by);
  ELSIF p_outcome = 'retry' AND a.attempts < 3 THEN
    next_status := 'queued';
    UPDATE public.technician_delay_alerts SET status = next_status, next_attempt_at = now() + interval '3 seconds', updated_at = now() WHERE id = a.id;
  ELSE
    next_status := CASE WHEN p_outcome = 'unknown' THEN 'unknown' ELSE 'failed' END;
    UPDATE public.technician_delay_alerts SET status = next_status, note = left(coalesce(p_note, 'Quo did not accept the text.'), 300), updated_at = now() WHERE id = a.id;
    PERFORM marshmallow_private.delay_alert_log(l, a.id, 'technician_delay_alert_failed', 'Delay text not confirmed: ' || left(coalesce(p_note, 'Quo did not accept the text.'), 300), a.created_by);
  END IF;
  IF next_status IN ('failed', 'unknown') THEN
    PERFORM marshmallow_private.delay_alert_notify(l, a.id,
      coalesce(left(p_note, 300), 'The delay text was not delivered.') || ' Please contact the technician.');
  END IF;
  RETURN next_status;
END $$;

-- 5. Delivery reports -----------------------------------------------------------
-- Quo reports delivered / undelivered / failed through the existing webhook. A text whose
-- send answer was lost is recognised by its exact words to that technician.
CREATE OR REPLACE FUNCTION marshmallow_private.trg_delay_alert_delivery()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE a public.technician_delay_alerts; l public.leads; bad boolean := NEW.status <> 'delivered';
BEGIN
  SELECT * INTO a FROM public.technician_delay_alerts WHERE quo_message_id = NEW.quo_message_id FOR UPDATE;
  IF NOT FOUND THEN
    SELECT t.* INTO a FROM public.technician_delay_alerts t JOIN public.quo_conversations c ON c.id = NEW.conversation_id
     WHERE t.status IN ('sending', 'unknown') AND t.quo_message_id IS NULL AND t.created_at > now() - interval '1 day'
       AND t.tech_key = marshmallow_private.schedule_phone_key(c.customer_number) AND btrim(t.body) = btrim(NEW.text)
     ORDER BY t.created_at DESC LIMIT 1 FOR UPDATE OF t;
  END IF;
  IF a.id IS NULL OR a.status = 'delivered' OR (bad AND a.status = 'failed') THEN RETURN NULL; END IF;
  UPDATE public.technician_delay_alerts SET status = CASE WHEN bad THEN 'failed' ELSE 'delivered' END, quo_message_id = NEW.quo_message_id,
    sent_at = coalesce(sent_at, now()), delivered_at = CASE WHEN NOT bad THEN now() END,
    note = CASE WHEN bad THEN 'The phone carrier did not deliver the text.' END, updated_at = now() WHERE id = a.id;
  SELECT * INTO l FROM public.leads WHERE id = a.lead_id;
  PERFORM marshmallow_private.delay_alert_log(l, a.id, CASE WHEN bad THEN 'technician_delay_alert_failed' ELSE 'technician_delay_alert_delivered' END,
    CASE WHEN bad THEN 'Delay text was not delivered to ' ELSE 'Delay text delivered to ' END || coalesce(a.tech_name, 'the technician') || '.', a.created_by);
  IF bad AND a.closed_at IS NULL THEN
    PERFORM marshmallow_private.delay_alert_notify(l, a.id, 'The delay text was not delivered. Please call the technician.');
  ELSIF NOT bad THEN
    UPDATE public.notifications SET read = true WHERE kind = 'technician_delay_alert' AND entity_id = a.id AND read = false;
  END IF;
  RETURN NULL;
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'technician delay delivery not recorded: %', SQLSTATE;
  RETURN NULL;
END $$;
DROP TRIGGER IF EXISTS technician_delay_delivery ON public.quo_messages;
CREATE TRIGGER technician_delay_delivery
  AFTER INSERT OR UPDATE OF status ON public.quo_messages
  FOR EACH ROW WHEN (NEW.status IN ('delivered', 'undelivered', 'failed') AND NEW.direction = 'outbound')
  EXECUTE FUNCTION marshmallow_private.trg_delay_alert_delivery();

-- 6. The job moved on -------------------------------------------------------------
CREATE OR REPLACE FUNCTION marshmallow_private.trg_delay_alert_job_changed()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE open_id uuid;
BEGIN
  SELECT id INTO open_id FROM public.technician_delay_alerts WHERE lead_id = NEW.id AND closed_at IS NULL;
  IF open_id IS NOT NULL THEN PERFORM marshmallow_private.delay_alert_close(open_id, 'job_changed'); END IF;
  RETURN NULL;
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'technician delay alert not closed: %', SQLSTATE;
  RETURN NULL;
END $$;
DROP TRIGGER IF EXISTS technician_delay_job_changed ON public.leads;
CREATE TRIGGER technician_delay_job_changed
  AFTER UPDATE OF status, tech_number, scheduled_date ON public.leads
  FOR EACH ROW WHEN (OLD.status IS DISTINCT FROM NEW.status OR OLD.tech_number IS DISTINCT FROM NEW.tech_number
    OR OLD.scheduled_date IS DISTINCT FROM NEW.scheduled_date)
  EXECUTE FUNCTION marshmallow_private.trg_delay_alert_job_changed();

-- 7. Safety net, every 20 seconds -------------------------------------------------
-- Reads two small partial indexes; calls the function only when something is waiting.
CREATE OR REPLACE FUNCTION marshmallow_private.delay_alert_sweep()
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE cfg marshmallow_private.delay_alert_config; item record; l public.leads;
BEGIN
  SELECT * INTO cfg FROM marshmallow_private.delay_alert_config;
  -- The function stopped while sending: it may have gone out, so ask a person.
  FOR item IN SELECT id FROM public.technician_delay_alerts WHERE status = 'sending' AND sending_at < now() - interval '45 seconds' LOOP
    PERFORM public.record_technician_delay_send(item.id, 'unknown', NULL, 'Quo did not confirm the delay text. Check the technician chat.');
  END LOOP;
  IF cfg.mode IS NULL OR cfg.mode = 'off' OR marshmallow_private.schedule_ingestion_paused() THEN RETURN; END IF;
  -- 60 seconds passed without an AI answer: tell the office once.
  FOR item IN UPDATE marshmallow_private.delay_alert_queue SET late_notified = true
    WHERE (read_through IS NULL OR message_at > read_through) AND NOT late_notified
      AND message_at < now() - interval '60 seconds' AND message_at > now() - interval '1 hour' RETURNING lead_id, message_at
  LOOP
    SELECT * INTO l FROM public.leads WHERE id = item.lead_id;
    INSERT INTO marshmallow_private.delay_alert_checks (lead_id, mode, decision, action, complaint_at) VALUES (l.id, cfg.mode, 'unavailable', 'too_slow', item.message_at);
    IF cfg.mode = 'on' THEN
      PERFORM marshmallow_private.delay_alert_notify(l, NULL, 'AI could not check a new customer text within 60 seconds. Please read the chat.');
    END IF;
  END LOOP;
  UPDATE marshmallow_private.delay_alert_queue SET read_through = message_at, claim = NULL, claimed_at = NULL
   WHERE (read_through IS NULL OR message_at > read_through) AND message_at < now() - interval '10 minutes';
  IF EXISTS (SELECT 1 FROM public.technician_delay_alerts WHERE status = 'queued' AND next_attempt_at <= now())
     OR EXISTS (SELECT 1 FROM marshmallow_private.delay_alert_queue WHERE (read_through IS NULL OR message_at > read_through)
                 AND attempts < 3 AND (claimed_at IS NULL OR claimed_at < now() - interval '25 seconds')) THEN
    PERFORM marshmallow_private.delay_alert_dispatch();
  END IF;
END $$;

-- 8. For signed-in users ------------------------------------------------------------
-- The open alert of each lead the caller may see. CS Admin gets on/off only.
CREATE OR REPLACE FUNCTION public.get_technician_delay_alerts(p_lead_ids uuid[])
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE uid uuid := auth.uid(); r text := marshmallow_private.caller_role();
BEGIN
  IF uid IS NULL OR r IS NULL OR r NOT IN ('admin', 'processor', 'cs_admin') THEN RETURN '[]'::jsonb; END IF;
  RETURN (SELECT coalesce(jsonb_agg(CASE WHEN r = 'cs_admin'
      THEN jsonb_build_object('lead_id', a.lead_id, 'id', a.id, 'complaint_at', a.complaint_at, 'updated_at', a.updated_at)
      ELSE jsonb_build_object('lead_id', a.lead_id, 'id', a.id, 'complaint_at', a.complaint_at, 'updated_at', a.updated_at,
        'status', a.status, 'source', a.source, 'reason', a.reason, 'note', a.note, 'quote', a.quote, 'complaint_count', a.complaint_count,
        'tech_name', a.tech_name, 'sent_at', a.sent_at, 'delivered_at', a.delivered_at, 'created_at', a.created_at,
        'tech_replied_at', CASE WHEN a.sent_at IS NOT NULL THEN marshmallow_private.delay_alert_tech_reply(a.tech_key, a.sent_at) END) END), '[]'::jsonb)
    FROM public.technician_delay_alerts a JOIN public.leads l ON l.id = a.lead_id
   WHERE a.closed_at IS NULL AND a.lead_id = ANY (p_lead_ids[1:200]) AND marshmallow_private.workflow_job_visible_to(uid, l));
END $$;

-- Admin / Processor press the button themselves. Same message, same limits on repeats.
CREATE OR REPLACE FUNCTION public.send_technician_delay_alert(p_lead_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE uid uuid := auth.uid(); cfg marshmallow_private.delay_alert_config; l public.leads; key text; line text; saved public.technician_delay_alerts; open_id uuid;
BEGIN
  IF uid IS NULL OR coalesce(marshmallow_private.caller_role(), '') NOT IN ('admin', 'processor') THEN
    RAISE EXCEPTION 'Only Admin and Processor can send a Technician Delay Alert.' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO l FROM public.leads WHERE id = p_lead_id FOR UPDATE;
  IF NOT FOUND OR NOT marshmallow_private.workflow_job_visible_to(uid, l) THEN
    RAISE EXCEPTION 'You cannot change this lead.' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO cfg FROM marshmallow_private.delay_alert_config;
  IF cfg.mode IS DISTINCT FROM 'on' THEN RAISE EXCEPTION 'Technician Delay Alert is not switched on yet.' USING ERRCODE = '22023'; END IF;
  IF NOT marshmallow_private.delay_alert_eligible(l, cfg.timezone, 7) THEN
    RAISE EXCEPTION 'The job needs an active status, a technician phone and an appointment from the last 7 days.' USING ERRCODE = '22023';
  END IF;
  key := marshmallow_private.schedule_phone_key(l.tech_number);
  IF EXISTS (SELECT 1 FROM public.technician_delay_alerts a WHERE a.lead_id = l.id AND a.tech_key = key
      AND a.status IN ('queued', 'sending', 'sent', 'delivered', 'unknown') AND a.created_at > now() - interval '60 minutes') THEN
    RAISE EXCEPTION 'This technician was already texted about this job in the last hour.' USING ERRCODE = '22023';
  END IF;
  line := marshmallow_private.delay_alert_line(key);
  IF line IS NULL THEN RAISE EXCEPTION 'No Quo line was found for this technician.' USING ERRCODE = '22023'; END IF;
  SELECT id INTO open_id FROM public.technician_delay_alerts WHERE lead_id = l.id AND closed_at IS NULL;
  IF open_id IS NOT NULL THEN PERFORM marshmallow_private.delay_alert_close(open_id, 'new_alert', uid); END IF;
  INSERT INTO public.technician_delay_alerts (lead_id, source, reason, status, tech_name, tech_key, scheduled_date, from_line, body, created_by)
  VALUES (l.id, 'manual', 'manual', 'queued', l.tech_name, key, l.scheduled_date, line, marshmallow_private.delay_alert_body(l), uid) RETURNING * INTO saved;
  PERFORM marshmallow_private.delay_alert_log(l, saved.id, 'technician_delay_alert_on', 'Technician Delay Alert turned on by hand.', uid);
  PERFORM marshmallow_private.delay_alert_dispatch();
  RETURN jsonb_build_object('id', saved.id, 'status', saved.status);
END $$;

CREATE OR REPLACE FUNCTION public.resolve_technician_delay_alert(p_alert_id uuid)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE uid uuid := auth.uid(); a public.technician_delay_alerts; l public.leads;
BEGIN
  IF uid IS NULL OR coalesce(marshmallow_private.caller_role(), '') NOT IN ('admin', 'processor') THEN
    RAISE EXCEPTION 'Only Admin and Processor can resolve a Technician Delay Alert.' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO a FROM public.technician_delay_alerts WHERE id = p_alert_id FOR UPDATE;
  SELECT * INTO l FROM public.leads WHERE id = a.lead_id;
  IF a.id IS NULL OR NOT marshmallow_private.workflow_job_visible_to(uid, l) THEN
    RAISE EXCEPTION 'You cannot change this alert.' USING ERRCODE = '42501';
  END IF;
  IF a.closed_at IS NOT NULL THEN RETURN false; END IF;
  PERFORM marshmallow_private.delay_alert_close(a.id, 'resolved', uid);
  PERFORM marshmallow_private.delay_alert_log(l, a.id, 'technician_delay_alert_resolved', 'Technician Delay Alert resolved.', uid);
  RETURN true;
END $$;

-- Admin: NULL reads; 'off' / 'trial' / 'on' changes the mode. Returns the last 30 AI checks.
CREATE OR REPLACE FUNCTION public.technician_delay_alert_settings(p_mode text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE uid uuid := auth.uid(); cfg marshmallow_private.delay_alert_config;
BEGIN
  IF uid IS NULL OR coalesce(marshmallow_private.caller_role(), '') <> 'admin' THEN RAISE EXCEPTION 'Admin only.' USING ERRCODE = '42501'; END IF;
  IF p_mode IS NOT NULL AND p_mode NOT IN ('off', 'trial', 'on') THEN RAISE EXCEPTION 'Unknown mode.' USING ERRCODE = '22023'; END IF;
  SELECT * INTO cfg FROM marshmallow_private.delay_alert_config FOR UPDATE;
  IF p_mode IS NOT NULL AND p_mode <> cfg.mode THEN
    UPDATE marshmallow_private.delay_alert_config SET mode = p_mode, changed_by = uid, changed_at = now() RETURNING * INTO cfg;
    INSERT INTO public.activity_logs (user_id, user_name, action, target_type, target_id, details)
    VALUES (uid, coalesce((SELECT full_name FROM public.profiles WHERE id = uid), 'Admin'), 'technician_delay_alert_mode', 'settings', 'technician_delay_alert',
      jsonb_build_object('message', 'Technician Delay Alert set to ' || initcap(p_mode) || '.')::text);
  END IF;
  RETURN jsonb_build_object('mode', cfg.mode, 'daily_limit', cfg.daily_limit,
    'texts_24h', (SELECT count(*) FROM public.technician_delay_alerts WHERE created_at > now() - interval '24 hours' AND sent_at IS NOT NULL),
    'checks', (SELECT coalesce(jsonb_agg(to_jsonb(c) ORDER BY c.created_at DESC), '[]'::jsonb) FROM (
      SELECT k.id, k.lead_id, l.job_id, k.mode, k.decision, k.action, k.quote, k.complaint_at, k.created_at
        FROM marshmallow_private.delay_alert_checks k JOIN public.leads l ON l.id = k.lead_id ORDER BY k.created_at DESC LIMIT 30) c));
END $$;

-- 9. Grants ---------------------------------------------------------------------------
DO $$
DECLARE f regprocedure;
BEGIN
  FOR f IN SELECT p.oid::regprocedure FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE (n.nspname = 'marshmallow_private' AND (p.proname LIKE 'delay\_alert\_%' OR p.proname LIKE 'trg\_delay\_alert\_%'))
       OR (n.nspname = 'public' AND p.proname IN ('claim_technician_delay_checks', 'finish_technician_delay_check', 'claim_technician_delay_sends',
         'record_technician_delay_send', 'get_technician_delay_alerts', 'send_technician_delay_alert', 'resolve_technician_delay_alert', 'technician_delay_alert_settings'))
  LOOP EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated', f); END LOOP;
END $$;
GRANT EXECUTE ON FUNCTION public.claim_technician_delay_checks(integer), public.finish_technician_delay_check(uuid, uuid, timestamptz, text, uuid),
  public.claim_technician_delay_sends(integer), public.record_technician_delay_send(uuid, text, text, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.get_technician_delay_alerts(uuid[]), public.send_technician_delay_alert(uuid),
  public.resolve_technician_delay_alert(uuid), public.technician_delay_alert_settings(text) TO authenticated;

-- 10. Live updates and timer ------------------------------------------------------------
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime')
     AND NOT EXISTS (SELECT 1 FROM pg_publication_tables WHERE pubname = 'supabase_realtime'
                      AND schemaname = 'public' AND tablename = 'technician_delay_alerts') THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.technician_delay_alerts;
  END IF;
END $$;
SELECT cron.schedule('technician-delay-alert', '20 seconds', 'SELECT marshmallow_private.delay_alert_sweep()');

COMMIT;

-- ROLLBACK (publish the previous CRM first; alert history is lost):
--   SELECT cron.unschedule('technician-delay-alert');
--   DROP TRIGGER IF EXISTS technician_delay_enqueue ON public.lead_contact_events;
--   DROP TRIGGER IF EXISTS technician_delay_delivery ON public.quo_messages;
--   DROP TRIGGER IF EXISTS technician_delay_job_changed ON public.leads;
--   DROP FUNCTION IF EXISTS public.technician_delay_alert_settings(text), public.resolve_technician_delay_alert(uuid),
--     public.send_technician_delay_alert(uuid), public.get_technician_delay_alerts(uuid[]),
--     public.record_technician_delay_send(uuid, text, text, text), public.claim_technician_delay_sends(integer),
--     public.finish_technician_delay_check(uuid, uuid, timestamptz, text, uuid), public.claim_technician_delay_checks(integer);
--   DROP FUNCTION IF EXISTS marshmallow_private.delay_alert_sweep(), marshmallow_private.trg_delay_alert_job_changed(),
--     marshmallow_private.trg_delay_alert_delivery(), marshmallow_private.trg_delay_alert_enqueue(), marshmallow_private.delay_alert_dispatch(),
--     marshmallow_private.delay_alert_close(uuid, text, uuid), marshmallow_private.delay_alert_log(public.leads, uuid, text, text, uuid),
--     marshmallow_private.delay_alert_notify(public.leads, uuid, text), marshmallow_private.delay_alert_tech_reply(text, timestamptz),
--     marshmallow_private.delay_alert_line(text), marshmallow_private.delay_alert_body(public.leads),
--     marshmallow_private.delay_alert_started(public.leads, text), marshmallow_private.delay_alert_eligible(public.leads, text, integer),
--     marshmallow_private.delay_alert_timezone(public.leads);
--   DROP TABLE IF EXISTS public.technician_delay_alerts;
--   DROP TABLE IF EXISTS marshmallow_private.delay_alert_queue, marshmallow_private.delay_alert_checks, marshmallow_private.delay_alert_config;
--   Notifications with kind = 'technician_delay_alert' are harmless if left.
