-- =============================================================================
-- Migration : 20261231001800_hold_ai_job_in_progress.sql
-- Purpose   : Put AI Job in Progress on hold to save OpenAI credits.
--
-- WHY
--   AI Job in Progress (job-start-monitor, gpt-4o-mini) is on hold for now.
--   Mode Off is the feature's own kill switch: dispatch_job_start_monitor returns
--   before calling the Edge Function and claim_job_start_checks claims nothing,
--   so no chat is sent to OpenAI and no lead is moved by AI.
--
-- WHAT
--   Sets marshmallow_private.job_start_config.mode = 'off' and writes the same
--   audit line the Admin control writes (action job_start_monitor_configure).
--   Nothing is dropped: the queue, saved results, cron entry and the AI marker on
--   leads already moved stay as they are. Processors move jobs by hand as usual.
--
-- APPLY
--   Idempotent. Check: SELECT mode FROM marshmallow_private.job_start_config;
--   returns off.
--
-- RESUME
--   Admin: Notifications > AI Job in Progress > Mode Trial (or On), with a reason.
-- =============================================================================

BEGIN;

INSERT INTO public.activity_logs(user_id, user_name, action, target_type, target_id, details)
SELECT NULL, 'System (migration)', 'job_start_monitor_configure', 'configuration', NULL,
       'Mode off: on hold to save AI credits (migration 20261231001800)'
FROM marshmallow_private.job_start_config c
WHERE c.id AND c.mode <> 'off';

UPDATE marshmallow_private.job_start_config
SET mode = 'off', changed_at = clock_timestamp()
WHERE id AND mode <> 'off';

COMMIT;
