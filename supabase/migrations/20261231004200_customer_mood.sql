-- =============================================================================
-- Customer Mood: how the customer is feeling, read from their Quo texts
-- =============================================================================
-- PURPOSE  Staff cannot see at a glance that a customer is angry, in a hurry or
--          confused. AI reads the saved customer texts and shows one of five moods
--          with the customer's own words; Admin and CS Admin can set it by hand.
--          Advisory only: nothing here changes a lead's status, priority or schedule,
--          and nothing is sent to the customer.
-- WHAT     * lead_customer_moods : the mood shown on a lead (ai or manual; AI never
--            overwrites manual). Separate from `leads` for the same reason as
--            lead_first_contacts: no Sheets outbox, urgent gate or "last edited" bump.
--          * marshmallow_private.customer_mood_queue : one row per lead with customer
--            texts, so the timer reads only leads with something new.
--          * claim_customer_mood_checks / save_customer_mood : service_role only, used
--            by the `customer-mood` Edge Function.
--          * set_customer_mood : manual choice, or NULL for "Use AI again". Audited.
--          * customer_mood_switch : Admin turns the AI reading on or off.
-- ACCESS   Feature Access section 'customer_mood': Admin and CS Admin by default,
--          grantable to Customer Service and Processor; never Operators (they cannot
--          read leads). Readers see moods only on leads their leads RLS lets them read.
-- COST     No AI call happens until 20261231004300_customer_mood_timer.sql is applied.
-- HARNESS  supabase/tests/210_customer_mood.sql via scripts/test-customer-mood-db.mjs
-- ROLLBACK bottom of this file. Idempotent. No change to leads, its RLS or its data.
-- =============================================================================
BEGIN;

-- 1. Tables -------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.lead_customer_moods (
  lead_id    uuid PRIMARY KEY REFERENCES public.leads(id) ON DELETE CASCADE,
  -- NULL: read, but no clear mood. No sign is shown.
  mood       text,
  source     text NOT NULL DEFAULT 'ai',
  quote      text,
  -- Time of the newest customer text the mood is based on (AI), NULL when set by hand.
  message_at timestamptz,
  set_by     uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT lead_customer_mood_value CHECK (mood IN ('calm', 'angry', 'hurry', 'casual', 'confused')),
  CONSTRAINT lead_customer_mood_source CHECK (source IN ('ai', 'manual')),
  CONSTRAINT lead_customer_mood_manual_set CHECK (source = 'ai' OR mood IS NOT NULL)
);
COMMENT ON TABLE public.lead_customer_moods IS
  'Customer mood per lead (advisory). Written only by save_customer_mood and set_customer_mood.';

CREATE TABLE IF NOT EXISTS marshmallow_private.customer_mood_queue (
  lead_id           uuid PRIMARY KEY REFERENCES public.leads(id) ON DELETE CASCADE,
  latest_message_at timestamptz NOT NULL,
  read_through      timestamptz,
  claimed_at        timestamptz
);
CREATE INDEX IF NOT EXISTS customer_mood_queue_waiting_idx
  ON marshmallow_private.customer_mood_queue (latest_message_at DESC)
  WHERE read_through IS NULL OR latest_message_at > read_through;

CREATE TABLE IF NOT EXISTS marshmallow_private.customer_mood_config (
  id         boolean PRIMARY KEY DEFAULT true CHECK (id),
  enabled    boolean NOT NULL DEFAULT true,
  changed_by uuid,
  changed_at timestamptz NOT NULL DEFAULT now()
);
INSERT INTO marshmallow_private.customer_mood_config (id) VALUES (true) ON CONFLICT DO NOTHING;
REVOKE ALL ON marshmallow_private.customer_mood_queue, marshmallow_private.customer_mood_config FROM PUBLIC, anon, authenticated;

-- 2. Who may see it -------------------------------------------------------------
CREATE OR REPLACE FUNCTION marshmallow_private.can_see_customer_mood(p_uid uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT p_uid IS NOT NULL
     AND (
       public.has_role(p_uid, 'admin'::public.app_role)
       OR (
         NOT public.has_role(p_uid, 'opr'::public.app_role)
         AND NOT public.has_role(p_uid, 'opr_admin'::public.app_role)
         AND coalesce(
           (SELECT np.allowed FROM public.navigation_permissions np
             WHERE np.user_id = p_uid AND np.nav_section = 'customer_mood'
             ORDER BY np.allowed DESC LIMIT 1),
           public.has_role(p_uid, 'cs_admin'::public.app_role))
       )
     );
$$;
REVOKE ALL ON FUNCTION marshmallow_private.can_see_customer_mood(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION marshmallow_private.can_see_customer_mood(uuid) TO authenticated, service_role;

ALTER TABLE public.lead_customer_moods ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.lead_customer_moods FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.lead_customer_moods TO authenticated;
GRANT ALL ON public.lead_customer_moods TO service_role;
DROP POLICY IF EXISTS "Mood users read moods of visible leads" ON public.lead_customer_moods;
CREATE POLICY "Mood users read moods of visible leads"
  ON public.lead_customer_moods FOR SELECT TO authenticated
  USING (
    (SELECT marshmallow_private.can_see_customer_mood((SELECT auth.uid())))
    AND EXISTS (SELECT 1 FROM public.leads l WHERE l.id = lead_customer_moods.lead_id)
  );

-- 3. What is waiting to be read --------------------------------------------------
CREATE OR REPLACE FUNCTION marshmallow_private.customer_mood_closed(p_status text)
RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
  SELECT coalesce(p_status, '') IN ('paid', 'job_done', 'cancelled', 'scammed');
$$;
REVOKE ALL ON FUNCTION marshmallow_private.customer_mood_closed(text) FROM PUBLIC, anon, authenticated;

-- lead_contact_events already maps every Quo text to its lead(s). A failure here must
-- never block Quo ingestion, so it only warns.
CREATE OR REPLACE FUNCTION marshmallow_private.trg_customer_mood_enqueue()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  INSERT INTO marshmallow_private.customer_mood_queue AS q (lead_id, latest_message_at)
  SELECT l.id, NEW.occurred_at FROM public.leads l
   WHERE l.id = NEW.lead_id AND NOT marshmallow_private.customer_mood_closed(l.status::text)
  ON CONFLICT (lead_id) DO UPDATE SET latest_message_at = excluded.latest_message_at
    WHERE excluded.latest_message_at > q.latest_message_at;
  RETURN NULL;
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'customer mood not queued: %', SQLSTATE;
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION marshmallow_private.trg_customer_mood_enqueue() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS customer_mood_enqueue ON public.lead_contact_events;
CREATE TRIGGER customer_mood_enqueue
  AFTER INSERT ON public.lead_contact_events
  FOR EACH ROW
  WHEN (NEW.kind = 'msg' AND NEW.direction = 'in' AND NEW.occurred_at > now() - interval '7 days')
  EXECUTE FUNCTION marshmallow_private.trg_customer_mood_enqueue();

-- A chat moved to another lead: the leads involved are read again, so one customer's
-- words never stay on another customer's lead.
CREATE OR REPLACE FUNCTION marshmallow_private.trg_customer_mood_relink()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  UPDATE marshmallow_private.customer_mood_queue q SET read_through = NULL, claimed_at = NULL
   WHERE q.lead_id IN (
     SELECT OLD.linked_lead_id UNION SELECT NEW.linked_lead_id
     UNION SELECT l.id FROM public.leads l
      WHERE marshmallow_private.schedule_phone_key(l.customer_phone) = marshmallow_private.schedule_phone_key(NEW.customer_number));
  RETURN NULL;
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'customer mood not re-queued: %', SQLSTATE;
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION marshmallow_private.trg_customer_mood_relink() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS customer_mood_relink ON public.quo_conversations;
CREATE TRIGGER customer_mood_relink
  AFTER UPDATE OF linked_lead_id ON public.quo_conversations
  FOR EACH ROW WHEN (OLD.linked_lead_id IS DISTINCT FROM NEW.linked_lead_id)
  EXECUTE FUNCTION marshmallow_private.trg_customer_mood_relink();

-- Open leads whose customer wrote in the last 7 days start in the queue.
INSERT INTO marshmallow_private.customer_mood_queue (lead_id, latest_message_at)
SELECT e.lead_id, max(e.occurred_at)
  FROM public.lead_contact_events e JOIN public.leads l ON l.id = e.lead_id
 WHERE e.kind = 'msg' AND e.direction = 'in' AND e.occurred_at > now() - interval '7 days'
   AND NOT marshmallow_private.customer_mood_closed(l.status::text)
 GROUP BY e.lead_id
ON CONFLICT (lead_id) DO NOTHING;

-- 4. For the customer-mood Edge Function (service_role only) -----------------------
-- Hands out leads with a new customer text, newest first, with their last 15 texts.
-- A claim lasts 15 minutes: a failed AI call is retried then, not on every run.
CREATE OR REPLACE FUNCTION public.claim_customer_mood_checks(p_limit integer DEFAULT 20)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  item record;
  texts jsonb;
  result jsonb := '[]'::jsonb;
  claim timestamptz := clock_timestamp();
BEGIN
  IF NOT coalesce((SELECT enabled FROM marshmallow_private.customer_mood_config), false) THEN RETURN result; END IF;

  DELETE FROM marshmallow_private.customer_mood_queue q USING public.leads l
   WHERE l.id = q.lead_id AND (q.read_through IS NULL OR q.latest_message_at > q.read_through)
     AND marshmallow_private.customer_mood_closed(l.status::text);

  FOR item IN
    SELECT q.lead_id, q.latest_message_at, marshmallow_private.schedule_phone_key(l.customer_phone) AS phone_key
      FROM marshmallow_private.customer_mood_queue q JOIN public.leads l ON l.id = q.lead_id
     WHERE (q.read_through IS NULL OR q.latest_message_at > q.read_through)
       AND q.latest_message_at <= now() - interval '1 minute' -- let a burst of texts finish
       AND (q.claimed_at IS NULL OR q.claimed_at < now() - interval '15 minutes')
       AND NOT EXISTS (SELECT 1 FROM public.lead_customer_moods m WHERE m.lead_id = q.lead_id AND m.source = 'manual')
     ORDER BY q.latest_message_at DESC
     LIMIT least(greatest(coalesce(p_limit, 20), 1), 40)
     FOR UPDATE OF q SKIP LOCKED
  LOOP
    SELECT jsonb_agg(jsonb_build_object('side', t.side, 'text', t.body, 'at', t.at) ORDER BY t.at) INTO texts
      FROM (
        SELECT CASE marshmallow_private.quo_contact_direction(m.direction, m.sender) WHEN 'in' THEN 'customer' ELSE 'team' END AS side,
               left(btrim(m.text), 800) AS body, coalesce(m.message_time, m.quo_created_at, m.created_at) AS at
          FROM public.quo_conversations c JOIN public.quo_messages m ON m.conversation_id = c.id
         WHERE (c.linked_lead_id = item.lead_id
                OR (c.linked_lead_id IS NULL AND item.phone_key IS NOT NULL
                    AND marshmallow_private.schedule_phone_key(c.customer_number) = item.phone_key))
           AND NOT marshmallow_private.quo_contact_is_call(m.quo_message_id, m.status)
           AND btrim(coalesce(m.text, '')) <> ''
           AND coalesce(m.message_time, m.quo_created_at, m.created_at) >= marshmallow_private.lead_contact_window_start(item.lead_id)
         ORDER BY at DESC LIMIT 15
      ) t;

    IF texts IS NULL OR NOT texts @> '[{"side":"customer"}]'::jsonb THEN
      -- Nothing of the customer's to read (only photos, or the chat moved away).
      UPDATE marshmallow_private.customer_mood_queue
         SET read_through = item.latest_message_at, claimed_at = NULL WHERE lead_id = item.lead_id;
      UPDATE public.lead_customer_moods
         SET mood = NULL, quote = NULL, message_at = NULL, updated_at = now()
       WHERE lead_id = item.lead_id AND source = 'ai' AND mood IS NOT NULL;
      CONTINUE;
    END IF;

    UPDATE marshmallow_private.customer_mood_queue SET claimed_at = claim WHERE lead_id = item.lead_id;
    result := result || jsonb_build_object('lead_id', item.lead_id, 'claim', claim,
      'read_through', item.latest_message_at, 'messages', texts);
  END LOOP;
  RETURN result;
END $$;
REVOKE ALL ON FUNCTION public.claim_customer_mood_checks(integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_customer_mood_checks(integer) TO service_role;

-- Saves one result. False: the claim is no longer valid or a person set the mood meanwhile.
CREATE OR REPLACE FUNCTION public.save_customer_mood(
  p_lead_id uuid, p_claim timestamptz, p_read_through timestamptz, p_mood text, p_quote text)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  UPDATE marshmallow_private.customer_mood_queue
     SET read_through = p_read_through, claimed_at = NULL
   WHERE lead_id = p_lead_id AND claimed_at = p_claim;
  IF NOT FOUND THEN RETURN false; END IF;

  INSERT INTO public.lead_customer_moods AS m (lead_id, mood, source, quote, message_at, set_by, updated_at)
  VALUES (p_lead_id, p_mood, 'ai', CASE WHEN p_mood IS NOT NULL THEN left(p_quote, 300) END, p_read_through, NULL, now())
  ON CONFLICT (lead_id) DO UPDATE
     SET mood = excluded.mood, quote = excluded.quote, message_at = excluded.message_at, set_by = NULL, updated_at = now()
   WHERE m.source = 'ai';
  RETURN FOUND;
END $$;
REVOKE ALL ON FUNCTION public.save_customer_mood(uuid, timestamptz, timestamptz, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.save_customer_mood(uuid, timestamptz, timestamptz, text, text) TO service_role;

-- 5. By hand (Admin and CS Admin) -------------------------------------------------
CREATE OR REPLACE FUNCTION public.set_customer_mood(p_lead_id uuid, p_mood text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  uid uuid := auth.uid();
  lead_row public.leads;
  before public.lead_customer_moods;
  saved public.lead_customer_moods;
  actor text;
  last_text timestamptz;
BEGIN
  IF uid IS NULL OR NOT marshmallow_private.can_see_customer_mood(uid)
     OR NOT (public.has_role(uid, 'admin'::public.app_role) OR public.has_role(uid, 'cs_admin'::public.app_role)) THEN
    RAISE EXCEPTION 'Only Admin and CS Admin can set the customer mood.' USING ERRCODE = '42501';
  END IF;
  IF p_mood IS NOT NULL AND p_mood NOT IN ('calm', 'angry', 'hurry', 'casual', 'confused') THEN
    RAISE EXCEPTION 'Unknown mood.' USING ERRCODE = '22023';
  END IF;
  SELECT * INTO lead_row FROM public.leads WHERE id = p_lead_id;
  IF NOT FOUND OR NOT marshmallow_private.workflow_job_visible_to(uid, lead_row) THEN
    RAISE EXCEPTION 'You cannot change this lead.' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO before FROM public.lead_customer_moods WHERE lead_id = p_lead_id FOR UPDATE;

  INSERT INTO public.lead_customer_moods AS m (lead_id, mood, source, set_by, updated_at)
  VALUES (p_lead_id, p_mood, CASE WHEN p_mood IS NULL THEN 'ai' ELSE 'manual' END, CASE WHEN p_mood IS NULL THEN NULL ELSE uid END, now())
  ON CONFLICT (lead_id) DO UPDATE
     SET mood = excluded.mood, source = excluded.source, set_by = excluded.set_by, quote = NULL, message_at = NULL, updated_at = now()
  RETURNING * INTO saved;

  IF p_mood IS NULL AND NOT marshmallow_private.customer_mood_closed(lead_row.status::text) THEN
    SELECT max(occurred_at) INTO last_text FROM public.lead_contact_events
     WHERE lead_id = p_lead_id AND kind = 'msg' AND direction = 'in';
    IF last_text IS NOT NULL THEN
      INSERT INTO marshmallow_private.customer_mood_queue AS q (lead_id, latest_message_at)
      VALUES (p_lead_id, last_text)
      ON CONFLICT (lead_id) DO UPDATE SET read_through = NULL, claimed_at = NULL;
    END IF;
  END IF;

  SELECT full_name INTO actor FROM public.profiles WHERE id = uid;
  INSERT INTO public.activity_logs (user_id, user_name, action, target_type, target_id, details)
  VALUES (uid, actor, CASE WHEN p_mood IS NULL THEN 'customer_mood_reset' ELSE 'customer_mood_set' END, 'lead', p_lead_id::text,
    jsonb_build_object('job_id', lead_row.job_id, 'target_name', lead_row.job_id,
      'mood_from', before.mood, 'mood_from_source', before.source, 'mood_to', p_mood,
      'message', CASE WHEN p_mood IS NULL THEN 'Customer mood handed back to AI.'
        ELSE 'Customer mood set to ' || CASE p_mood WHEN 'hurry' THEN 'In a hurry' ELSE initcap(p_mood) END || ' by hand.' END)::text);

  RETURN to_jsonb(saved);
END $$;
REVOKE ALL ON FUNCTION public.set_customer_mood(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.set_customer_mood(uuid, text) TO authenticated;

-- NULL reads the switch; true / false changes it. Moods already shown stay.
CREATE OR REPLACE FUNCTION public.customer_mood_switch(p_enabled boolean DEFAULT NULL)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE uid uuid := auth.uid(); current_value boolean;
BEGIN
  IF uid IS NULL OR NOT public.has_role(uid, 'admin'::public.app_role) THEN
    RAISE EXCEPTION 'Admin only.' USING ERRCODE = '42501';
  END IF;
  SELECT enabled INTO current_value FROM marshmallow_private.customer_mood_config;
  IF p_enabled IS NULL OR p_enabled = current_value THEN RETURN current_value; END IF;
  UPDATE marshmallow_private.customer_mood_config SET enabled = p_enabled, changed_by = uid, changed_at = now();
  INSERT INTO public.activity_logs (user_id, user_name, action, target_type, target_id, details)
  VALUES (uid, (SELECT full_name FROM public.profiles WHERE id = uid), 'customer_mood_switched', 'settings', 'customer_mood',
    jsonb_build_object('message', 'AI Customer Mood turned ' || CASE WHEN p_enabled THEN 'on' ELSE 'off' END || '.')::text);
  RETURN p_enabled;
END $$;
REVOKE ALL ON FUNCTION public.customer_mood_switch(boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.customer_mood_switch(boolean) TO authenticated;

-- 6. Live updates -----------------------------------------------------------------
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime')
     AND NOT EXISTS (SELECT 1 FROM pg_publication_tables WHERE pubname = 'supabase_realtime'
                      AND schemaname = 'public' AND tablename = 'lead_customer_moods') THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.lead_customer_moods;
  END IF;
END $$;

COMMIT;

-- ROLLBACK (roll back 20261231004300 first; manual moods are lost):
--   DROP TRIGGER IF EXISTS customer_mood_enqueue ON public.lead_contact_events;
--   DROP TRIGGER IF EXISTS customer_mood_relink ON public.quo_conversations;
--   DROP FUNCTION IF EXISTS public.customer_mood_switch(boolean);
--   DROP FUNCTION IF EXISTS public.set_customer_mood(uuid, text);
--   DROP FUNCTION IF EXISTS public.save_customer_mood(uuid, timestamptz, timestamptz, text, text);
--   DROP FUNCTION IF EXISTS public.claim_customer_mood_checks(integer);
--   DROP TABLE IF EXISTS public.lead_customer_moods;
--   DROP TABLE IF EXISTS marshmallow_private.customer_mood_queue, marshmallow_private.customer_mood_config;
--   DROP FUNCTION IF EXISTS marshmallow_private.trg_customer_mood_enqueue();
--   DROP FUNCTION IF EXISTS marshmallow_private.trg_customer_mood_relink();
--   DROP FUNCTION IF EXISTS marshmallow_private.customer_mood_closed(text);
--   DROP FUNCTION IF EXISTS marshmallow_private.can_see_customer_mood(uuid);
-- Feature Access rows with nav_section = 'customer_mood' are harmless if left.
