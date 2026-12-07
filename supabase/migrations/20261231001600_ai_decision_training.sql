-- =============================================================================
-- AI decision training: learn status and tag decisions from the office team
-- =============================================================================
-- Purpose (2026-12-07): before more status/tag changes are handed to AI, the
-- system must learn how people decide. This migration is the foundation:
--   * every status or tag change on a lead is recorded as a decision example
--     (from -> to, who, human / ai / system, when, a small non-personal snapshot).
--     Manual tag changes were not recorded anywhere before this.
--   * a change undone within 48 hours marks the earlier example as reverted, so a
--     mistake is never used as a lesson (and an AI change undone by a person counts
--     as a wrong AI decision).
--   * shadow predictions: what AI would have done. A later human change on the same
--     lead judges it automatically (match / mismatch). Nothing here changes a lead.
--   * a frozen exam set (held-back human examples) and versioned AI instructions.
--   * Admin-only RPC ai_training_monitor: status, recording on/off, history
--     backfill from activity_logs status_changed entries, freezing the exam.
--
-- Privacy: examples store no names, phones, addresses or chat text. The chat
-- context is found later from the lead and the decision time (Quo messages before
-- decided_at), so the trigger does one small insert per change.
-- Never: changes a lead, sets paid, sends messages, or calls an AI provider.
-- The shadow worker (Edge Function) is a later, separately approved step; its
-- write path record_ai_shadow_prediction is service_role only.
--
-- Apply manually after 20261231001500_ai_job_in_progress_customer_rule.sql
-- (uses leads.status_source, leads.cs_tag_source and workflow_role()).
-- Isolated harness: supabase/tests/168_ai_decision_training.sql via
-- scripts/test-job-start-db.mjs. Idempotent. Rollback at the end.
-- =============================================================================

CREATE SCHEMA IF NOT EXISTS marshmallow_private;

-- 1. Settings (one row): recording kill switch ------------------------------
CREATE TABLE IF NOT EXISTS marshmallow_private.ai_training_config (
  id boolean PRIMARY KEY DEFAULT true CHECK (id),
  recording boolean NOT NULL DEFAULT true,
  installed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  changed_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
INSERT INTO marshmallow_private.ai_training_config(id) VALUES (true) ON CONFLICT (id) DO NOTHING;

-- 2. What people (and AI) decided ---------------------------------------------
CREATE TABLE IF NOT EXISTS marshmallow_private.ai_decision_examples (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  lead_id uuid NOT NULL REFERENCES public.leads(id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('status', 'tag')),
  from_value text,
  to_value text,
  source text NOT NULL CHECK (source IN ('human', 'ai', 'system')),
  actor_id uuid,
  actor_role text,
  decided_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  lead_state jsonb NOT NULL DEFAULT '{}'::jsonb,
  origin text NOT NULL DEFAULT 'live' CHECK (origin IN ('live', 'history')),
  history_log_id uuid UNIQUE,
  reverted_at timestamptz
);
CREATE INDEX IF NOT EXISTS ai_decision_examples_lead_idx ON marshmallow_private.ai_decision_examples(lead_id, kind, decided_at DESC);
CREATE INDEX IF NOT EXISTS ai_decision_examples_rule_idx ON marshmallow_private.ai_decision_examples(kind, from_value, to_value, decided_at DESC);

-- 3. Versioned AI instructions per rule ----------------------------------------
CREATE TABLE IF NOT EXISTS marshmallow_private.ai_prompt_versions (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  rule_key text NOT NULL,
  version integer NOT NULL CHECK (version > 0),
  instructions text NOT NULL CHECK (length(btrim(instructions)) > 0),
  notes text,
  active boolean NOT NULL DEFAULT false,
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (rule_key, version)
);
CREATE UNIQUE INDEX IF NOT EXISTS ai_prompt_versions_one_active ON marshmallow_private.ai_prompt_versions(rule_key) WHERE active;

-- 4. What AI would have done (shadow mode: never applied) ----------------------
CREATE TABLE IF NOT EXISTS marshmallow_private.ai_shadow_predictions (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  lead_id uuid NOT NULL REFERENCES public.leads(id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('status', 'tag')),
  predicted_from text,
  predicted_to text NOT NULL,
  confidence integer NOT NULL CHECK (confidence BETWEEN 0 AND 100),
  evidence jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(evidence) = 'object'),
  prompt_version_id bigint REFERENCES marshmallow_private.ai_prompt_versions(id),
  model text,
  predicted_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  verdict text NOT NULL DEFAULT 'pending' CHECK (verdict IN ('pending', 'match', 'mismatch', 'not_judged')),
  example_id bigint REFERENCES marshmallow_private.ai_decision_examples(id) ON DELETE SET NULL,
  compared_at timestamptz
);
CREATE INDEX IF NOT EXISTS ai_shadow_predictions_pending_idx ON marshmallow_private.ai_shadow_predictions(lead_id, kind, predicted_at) WHERE verdict = 'pending';
CREATE INDEX IF NOT EXISTS ai_shadow_predictions_rule_idx ON marshmallow_private.ai_shadow_predictions(kind, predicted_from, predicted_to);

-- 5. Frozen exam: held-back human examples, never shown to the AI as examples ---
CREATE TABLE IF NOT EXISTS marshmallow_private.ai_eval_set (
  example_id bigint PRIMARY KEY REFERENCES marshmallow_private.ai_decision_examples(id) ON DELETE CASCADE,
  added_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

REVOKE ALL ON marshmallow_private.ai_training_config, marshmallow_private.ai_decision_examples,
  marshmallow_private.ai_prompt_versions, marshmallow_private.ai_shadow_predictions, marshmallow_private.ai_eval_set
  FROM PUBLIC, anon, authenticated;

-- 6. Helpers --------------------------------------------------------------------
CREATE OR REPLACE FUNCTION marshmallow_private.ai_try_jsonb(t text) RETURNS jsonb
LANGUAGE plpgsql IMMUTABLE SET search_path='' AS $$
BEGIN
  IF t IS NULL OR left(btrim(t), 1) <> '{' THEN RETURN NULL; END IF;
  RETURN t::jsonb;
EXCEPTION WHEN others THEN RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION marshmallow_private.ai_try_jsonb(text) FROM PUBLIC, anon, authenticated;

-- 7. Record one example per changed field; never blocks the lead update ---------
CREATE OR REPLACE FUNCTION marshmallow_private.ai_record_decision(
  l public.leads, k text, old_value text, new_value text, src text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE example bigint; actor uuid := auth.uid();
BEGIN
  -- An earlier change undone within 48 hours is a mistake, not a lesson.
  UPDATE marshmallow_private.ai_decision_examples SET reverted_at = clock_timestamp()
   WHERE lead_id = l.id AND kind = k AND reverted_at IS NULL AND decided_at >= clock_timestamp() - interval '48 hours'
     AND from_value IS NOT DISTINCT FROM new_value AND to_value IS NOT DISTINCT FROM old_value;
  INSERT INTO marshmallow_private.ai_decision_examples(lead_id, kind, from_value, to_value, source, actor_id, actor_role, lead_state)
  VALUES (l.id, k, old_value, new_value, src, actor,
    (SELECT min(role::text) FROM public.user_roles WHERE user_id = actor),
    jsonb_build_object('status', CASE WHEN k = 'status' THEN old_value ELSE l.status END,
      'cs_tag', CASE WHEN k = 'tag' THEN old_value ELSE l.cs_tag END,
      'service_type', l.service_type, 'scheduled_date', l.scheduled_date, 'scheduled_time_start', l.scheduled_time_start,
      'has_tech', (nullif(btrim(coalesce(l.tech_number, '')), '') IS NOT NULL),
      'lead_age_hours', round(extract(epoch FROM clock_timestamp() - l.created_at) / 3600)))
  RETURNING id INTO example;
  -- A person's change judges the AI's open shadow predictions for this lead.
  UPDATE marshmallow_private.ai_shadow_predictions
     SET verdict = CASE WHEN src <> 'human' THEN 'not_judged' WHEN predicted_to IS NOT DISTINCT FROM new_value THEN 'match' ELSE 'mismatch' END,
         example_id = example, compared_at = clock_timestamp()
   WHERE lead_id = l.id AND kind = k AND verdict = 'pending' AND predicted_at >= clock_timestamp() - interval '72 hours'
     AND predicted_from IS NOT DISTINCT FROM old_value;
END $$;
REVOKE ALL ON FUNCTION marshmallow_private.ai_record_decision(public.leads, text, text, text, text) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION marshmallow_private.ai_capture_decisions() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE system_actor boolean := auth.uid() IS NULL;
BEGIN
  IF NOT coalesce((SELECT recording FROM marshmallow_private.ai_training_config WHERE id), false) THEN RETURN NULL; END IF;
  BEGIN
    IF OLD.status IS DISTINCT FROM NEW.status THEN
      PERFORM marshmallow_private.ai_record_decision(NEW, 'status', OLD.status::text, NEW.status::text,
        CASE WHEN NEW.status_source = 'ai' THEN 'ai' WHEN system_actor THEN 'system' ELSE 'human' END);
    END IF;
    IF OLD.cs_tag IS DISTINCT FROM NEW.cs_tag THEN
      PERFORM marshmallow_private.ai_record_decision(NEW, 'tag', OLD.cs_tag::text, NEW.cs_tag::text,
        CASE WHEN NEW.cs_tag_source = 'ai' THEN 'ai' WHEN system_actor THEN 'system' ELSE 'human' END);
    END IF;
  EXCEPTION WHEN others THEN
    -- Training data must never stop a status or tag change.
    RAISE WARNING 'ai decision example not recorded: %', SQLERRM;
  END;
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION marshmallow_private.ai_capture_decisions() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS leads_ai_capture_decisions ON public.leads;
CREATE TRIGGER leads_ai_capture_decisions AFTER UPDATE OF status, cs_tag ON public.leads
  FOR EACH ROW WHEN (OLD.status IS DISTINCT FROM NEW.status OR OLD.cs_tag IS DISTINCT FROM NEW.cs_tag)
  EXECUTE FUNCTION marshmallow_private.ai_capture_decisions();

-- 8. Shadow worker write path (service_role only; the worker is a later step) ---
CREATE OR REPLACE FUNCTION public.record_ai_shadow_prediction(p jsonb) RETURNS bigint
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE l public.leads%rowtype; k text := p->>'kind'; current_value text; new_id bigint;
BEGIN
  IF k IS NULL OR k NOT IN ('status', 'tag') THEN RAISE EXCEPTION 'kind must be status or tag' USING errcode = '22023'; END IF;
  IF nullif(btrim(coalesce(p->>'to', '')), '') IS NULL THEN RAISE EXCEPTION 'to is required' USING errcode = '22023'; END IF;
  SELECT * INTO l FROM public.leads WHERE id = (p->>'lead_id')::uuid;
  IF NOT FOUND THEN RAISE EXCEPTION 'Lead not found' USING errcode = '22023'; END IF;
  current_value := CASE WHEN k = 'status' THEN l.status::text ELSE l.cs_tag::text END;
  -- The prediction must start from what the lead is now, or it can never be judged.
  IF current_value IS DISTINCT FROM p->>'from' THEN RAISE EXCEPTION 'Lead changed since the check' USING errcode = 'PT409'; END IF;
  INSERT INTO marshmallow_private.ai_shadow_predictions(lead_id, kind, predicted_from, predicted_to, confidence, evidence, prompt_version_id, model)
  VALUES (l.id, k, current_value, p->>'to', (p->>'confidence')::integer, coalesce(p->'evidence', '{}'::jsonb),
    (p->>'prompt_version_id')::bigint, left(p->>'model', 100))
  RETURNING id INTO new_id;
  RETURN new_id;
END $$;
REVOKE ALL ON FUNCTION public.record_ai_shadow_prediction(jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.record_ai_shadow_prediction(jsonb) TO service_role;

-- 9. Admin: status, recording on/off, history backfill, freeze exam -------------
CREATE OR REPLACE FUNCTION public.ai_training_monitor(p_input jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE
  a text := p_input->>'action'; c marshmallow_private.ai_training_config%rowtype;
  reason text := btrim(coalesce(p_input->>'reason', '')); who text; n integer;
  per_rule integer := greatest(least(coalesce((p_input->>'perRule')::integer, 20), 100), 1);
BEGIN
  -- Training data spans every lead: Admin only.
  IF marshmallow_private.workflow_role() IS DISTINCT FROM 'admin' THEN
    RAISE EXCEPTION 'Only Admin can open AI training' USING errcode = '42501'; END IF;
  SELECT * INTO c FROM marshmallow_private.ai_training_config WHERE id;
  SELECT coalesce(full_name, 'Admin') INTO who FROM public.profiles WHERE id = auth.uid();

  IF a = 'status' THEN
    RETURN jsonb_build_object(
      'recording', c.recording, 'installed_at', c.installed_at, 'changed_at', c.changed_at,
      'totals', coalesce((SELECT jsonb_agg(t ORDER BY t.kind, t.source, t.origin) FROM (
        SELECT kind, source, origin, count(*)::int AS total,
          count(*) FILTER (WHERE decided_at >= now() - interval '30 days')::int AS last_30_days,
          count(*) FILTER (WHERE reverted_at IS NOT NULL)::int AS reverted
        FROM marshmallow_private.ai_decision_examples GROUP BY kind, source, origin) t), '[]'::jsonb),
      'top', coalesce((SELECT jsonb_agg(t ORDER BY t.total DESC, t.kind, t.from_value, t.to_value) FROM (
        SELECT kind, from_value, to_value, count(*)::int AS total, count(*) FILTER (WHERE reverted_at IS NOT NULL)::int AS reverted
        FROM marshmallow_private.ai_decision_examples WHERE source = 'human' AND decided_at >= now() - interval '30 days'
        GROUP BY kind, from_value, to_value ORDER BY count(*) DESC LIMIT 15) t), '[]'::jsonb),
      'exam_size', (SELECT count(*)::int FROM marshmallow_private.ai_eval_set),
      'active_prompts', (SELECT count(*)::int FROM marshmallow_private.ai_prompt_versions WHERE active),
      'shadow', coalesce((SELECT jsonb_agg(t ORDER BY t.total DESC) FROM (
        SELECT p.kind, p.predicted_from AS from_value, p.predicted_to AS to_value, count(*)::int AS total,
          count(*) FILTER (WHERE verdict = 'match')::int AS match, count(*) FILTER (WHERE verdict = 'mismatch')::int AS mismatch,
          count(*) FILTER (WHERE verdict = 'pending' AND predicted_at >= now() - interval '72 hours')::int AS pending,
          count(*) FILTER (WHERE verdict = 'pending' AND predicted_at < now() - interval '72 hours')::int AS no_human_change,
          round(avg(extract(epoch FROM e.decided_at - p.predicted_at) / 60) FILTER (WHERE verdict = 'match'))::int AS avg_minutes_earlier
        FROM marshmallow_private.ai_shadow_predictions p LEFT JOIN marshmallow_private.ai_decision_examples e ON e.id = p.example_id
        GROUP BY p.kind, p.predicted_from, p.predicted_to) t), '[]'::jsonb));
  END IF;

  IF a = 'configure' THEN
    IF jsonb_typeof(p_input->'recording') <> 'boolean' THEN RAISE EXCEPTION 'recording must be true or false' USING errcode = '22023'; END IF;
    IF length(reason) < 10 THEN RAISE EXCEPTION 'Give a reason (at least 10 characters)' USING errcode = '22023'; END IF;
    IF (p_input->>'expectedChangedAt')::timestamptz IS DISTINCT FROM c.changed_at THEN
      RAISE EXCEPTION 'Another Admin changed this setting. Refresh.' USING errcode = 'PT409'; END IF;
    UPDATE marshmallow_private.ai_training_config SET recording = (p_input->>'recording')::boolean, changed_at = clock_timestamp() WHERE id;
    INSERT INTO public.activity_logs(user_id, user_name, action, target_type, target_id, details)
      VALUES (auth.uid(), who, 'ai_training_configure', 'configuration', NULL,
        'Recording ' || CASE WHEN (p_input->>'recording')::boolean THEN 'on' ELSE 'off' END || ': ' || reason);
    RETURN jsonb_build_object('saved', true);
  END IF;

  IF a = 'backfill' THEN
    -- Past status changes from the activity log (before recording started, so live
    -- changes are never counted twice). Re-running adds nothing new.
    INSERT INTO marshmallow_private.ai_decision_examples(lead_id, kind, from_value, to_value, source, actor_id, actor_role,
      decided_at, lead_state, origin, history_log_id)
    SELECT l.id, 'status', h.d->>'status_from', h.d->>'status_to', CASE WHEN h.user_id IS NULL THEN 'system' ELSE 'human' END,
      h.user_id, (SELECT min(role::text) FROM public.user_roles WHERE user_id = h.user_id), h.created_at,
      jsonb_build_object('status', h.d->>'status_from'), 'history', h.id
    FROM (SELECT a.id, a.user_id, a.created_at, marshmallow_private.ai_try_jsonb(a.details) AS d,
            CASE WHEN a.target_id ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN a.target_id::uuid END AS lead_id
          FROM public.activity_logs a
          WHERE a.action IN ('status_changed', 'status_change') AND a.target_type = 'lead' AND a.created_at < c.installed_at) h
    JOIN public.leads l ON l.id = h.lead_id
    WHERE nullif(h.d->>'status_from', '') IS NOT NULL AND nullif(h.d->>'status_to', '') IS NOT NULL
      AND h.d->>'status_from' <> h.d->>'status_to'
    ON CONFLICT (history_log_id) DO NOTHING;
    GET DIAGNOSTICS n = ROW_COUNT;
    UPDATE marshmallow_private.ai_decision_examples e SET reverted_at = r.decided_at
      FROM marshmallow_private.ai_decision_examples r
     WHERE e.origin = 'history' AND e.reverted_at IS NULL AND r.lead_id = e.lead_id AND r.kind = e.kind
       AND r.from_value = e.to_value AND r.to_value = e.from_value
       AND r.decided_at > e.decided_at AND r.decided_at <= e.decided_at + interval '48 hours';
    INSERT INTO public.activity_logs(user_id, user_name, action, target_type, target_id, details)
      VALUES (auth.uid(), who, 'ai_training_backfill', 'configuration', NULL, 'Added ' || n || ' past status changes');
    RETURN jsonb_build_object('saved', true, 'added', n);
  END IF;

  IF a = 'freeze_exam' THEN
    -- Adds up to perRule held-back human examples per rule; the exam only grows.
    INSERT INTO marshmallow_private.ai_eval_set(example_id)
    WITH have AS (
      SELECT x.kind, x.from_value, x.to_value, count(*) AS n
      FROM marshmallow_private.ai_eval_set s JOIN marshmallow_private.ai_decision_examples x ON x.id = s.example_id
      GROUP BY x.kind, x.from_value, x.to_value),
    ranked AS (
      SELECT e.id, e.kind, e.from_value, e.to_value,
        row_number() OVER (PARTITION BY e.kind, e.from_value, e.to_value ORDER BY md5(e.id::text)) AS rn
      FROM marshmallow_private.ai_decision_examples e
      WHERE e.source = 'human' AND e.reverted_at IS NULL AND e.decided_at < now() - interval '48 hours'
        AND NOT EXISTS (SELECT 1 FROM marshmallow_private.ai_eval_set s WHERE s.example_id = e.id))
    SELECT r.id FROM ranked r LEFT JOIN have h ON h.kind = r.kind
      AND h.from_value IS NOT DISTINCT FROM r.from_value AND h.to_value IS NOT DISTINCT FROM r.to_value
    WHERE r.rn <= per_rule - coalesce(h.n, 0)
    ON CONFLICT (example_id) DO NOTHING;
    GET DIAGNOSTICS n = ROW_COUNT;
    RETURN jsonb_build_object('saved', true, 'added', n);
  END IF;

  RAISE EXCEPTION 'Unknown action' USING errcode = '22023';
END $$;
REVOKE ALL ON FUNCTION public.ai_training_monitor(jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.ai_training_monitor(jsonb) TO authenticated;

-- =============================================================================
-- Rollback (stops recording; keeps no lead data changes because none were made):
--   Quick stop: Admin turns Recording off in Notifications > AI training, or
--     UPDATE marshmallow_private.ai_training_config SET recording = false, changed_at = now();
--   Full removal:
--     DROP TRIGGER IF EXISTS leads_ai_capture_decisions ON public.leads;
--     DROP FUNCTION IF EXISTS public.ai_training_monitor(jsonb), public.record_ai_shadow_prediction(jsonb),
--       marshmallow_private.ai_capture_decisions(), marshmallow_private.ai_record_decision(public.leads, text, text, text, text),
--       marshmallow_private.ai_try_jsonb(text);
--     DROP TABLE IF EXISTS marshmallow_private.ai_eval_set, marshmallow_private.ai_shadow_predictions,
--       marshmallow_private.ai_prompt_versions, marshmallow_private.ai_decision_examples, marshmallow_private.ai_training_config;
--   (Dropping the tables deletes the collected training examples.)
-- =============================================================================
