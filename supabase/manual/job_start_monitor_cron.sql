-- MANUAL APPROVAL REQUIRED. Registers a recurring production worker invocation.
-- Do not execute as part of local validation or a schema migration.
-- First apply supabase/migrations/20261231001200_ai_job_in_progress.sql, deploy
-- the job-start-monitor Edge Function with secret JOB_START_MONITOR_CRON_SECRET,
-- and add the Vault entry job_start_monitor_cron_secret with the SAME value
-- (schedule_monitor_project_url is reused). Never commit/print the secret value.
-- Every 5 minutes; the dispatcher calls the worker only when a job is due.
DO $$
BEGIN
  IF NOT EXISTS(SELECT 1 FROM cron.job WHERE jobname='job-start-monitor') THEN
    PERFORM cron.schedule('job-start-monitor','*/5 * * * *',
      'SELECT marshmallow_private.dispatch_job_start_monitor()');
  END IF;
END $$;
-- Rollback: turn the check Off using the audited Admin control, then
-- SELECT cron.unschedule(jobid) FROM cron.job WHERE jobname='job-start-monitor';
-- Do not bulk revert statuses.
