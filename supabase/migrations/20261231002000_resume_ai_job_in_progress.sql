-- =============================================================================
-- Migration : 20261231002000_resume_ai_job_in_progress.sql
-- Purpose   : Resume AI Job in Progress (mode On) after the hold in
--             20261231001800_hold_ai_job_in_progress.sql.
--
-- WHY
--   Manager's decision (2026-12-09): turn the AI check back on with these rules
--   (20261231001500 + 20261231001900):
--     * customer confirms the technician contacted them -> Job in Progress (AI);
--     * technician only -> AI suggestion alert for Admin / Processor;
--     * technician says the job is completed -> Payment Pending (AI).
--
-- WHAT
--   Sets marshmallow_private.job_start_config.mode = 'on' and writes the same
--   audit line the Admin control writes (action job_start_monitor_configure).
--   OpenAI checks start again (gpt-4o-mini, at most 300 a day, existing cap).
--
-- APPLY (last, separately approved)
--   Only after 20261231001900 is applied AND the job-start-monitor Edge Function
--   from the same commit is deployed. Idempotent. Check:
--   SELECT mode FROM marshmallow_private.job_start_config;  -> on
--
-- STOP / ROLLBACK
--   Admin: Notifications > AI Job in Progress > Mode Off, with a reason; or
--   re-apply 20261231001800_hold_ai_job_in_progress.sql.
-- =============================================================================

BEGIN;

INSERT INTO public.activity_logs(user_id, user_name, action, target_type, target_id, details)
SELECT NULL, 'System (migration)', 'job_start_monitor_configure', 'configuration', NULL,
       'Mode on: resumed by manager''s decision 2026-12-09 (customer confirms -> Job in Progress; technician only -> suggestion alert; technician says completed -> Payment Pending) (migration 20261231002000)'
FROM marshmallow_private.job_start_config c
WHERE c.id AND c.mode <> 'on';

UPDATE marshmallow_private.job_start_config
SET mode = 'on', changed_at = clock_timestamp()
WHERE id AND mode <> 'on';

COMMIT;
