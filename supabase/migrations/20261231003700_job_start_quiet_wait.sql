-- =============================================================================
-- Migration : 20261231003700_job_start_quiet_wait.sql
-- Applied   : NOT YET (apply only with explicit approval)
-- Purpose   : AI Job in Progress reads a burst of messages once.
--
-- DEFECT (2026-12-31): every new message made the job due for an AI check at once,
--   so one conversation was read again every 5 minutes (313 checks for about 28
--   jobs in a week; 278 answered "not yet" or "blocked").
-- WHAT: a job already checked becomes due 10 minutes after its new message. Messages
--   that arrive meanwhile are read in the same check and do not move the time, so a
--   busy chat is never put off for longer. A job's first check is not delayed.
-- NOT CHANGED: which jobs are checked, the rules, alerts, daily limit, permissions.
-- HARNESS   : supabase/tests/187_job_start_quiet_wait.sql (isolated only).
-- ROLLBACK  : re-create the function with available_at = now(). Idempotent.
-- =============================================================================
CREATE OR REPLACE FUNCTION marshmallow_private.job_start_refresh_queue(p_tz text)
RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path TO '' AS $function$
  INSERT INTO marshmallow_private.job_start_queue AS q (lead_id, seen_event_at)
  SELECT l.id, (SELECT max(v.last_message_time) FROM marshmallow_private.job_start_conversations(l) v)
  FROM public.leads l
  WHERE l.status IN ('scheduled', 'tech_conversate_cx', 'job_in_progress') AND marshmallow_private.job_start_eligible(l, p_tz)
  ON CONFLICT (lead_id) DO UPDATE SET generation = q.generation + 1, state = 'pending',
    available_at = greatest(now(), EXCLUDED.seen_event_at + interval '10 minutes'),
    attempts = 0, lease = NULL, lease_until = NULL
  WHERE q.state = 'checked' AND EXCLUDED.seen_event_at IS NOT NULL
    AND (q.seen_event_at IS NULL OR EXCLUDED.seen_event_at > q.seen_event_at);
$function$;
REVOKE ALL ON FUNCTION marshmallow_private.job_start_refresh_queue(text) FROM PUBLIC, anon, authenticated;
