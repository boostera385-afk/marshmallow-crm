# AI Job in Progress (2026-12-04)

## Business rule
After a job is **Scheduled**, CS asks the customer whether the technician contacted
them, and the Processor asks the technician whether he talked with the customer.

| What the chats show (after the appointment start) | Result |
| --- | --- |
| Technician **and** customer confirm contact (talked, on the way, arrived, working, done) | Lead moves to **Job in Progress** automatically, with an **AI** marker (`leads.status_source = 'ai'`) |
| Only one side confirms (60% rule: each side 60 points, both 100) | Suggestion in Notifications > **AI Job in Progress**; Admin or Processor clicks **Move to Job in Progress** |
| A problem from either side (tech cannot reach the customer / declines; customer says no-show, cancels, reschedules, holds) | Nothing changes; shown as a problem |
| Nothing from either side | Nothing changes; re-checked when a new message or call arrives |

Only leads in status `scheduled`, appointment start passed within the last 7 days
(America/New_York), valid technician number different from the customer's, and no
pending cancellation, payment or quote approval. The agreed schedule
(`scheduled_date`, times, `customer_schedule_requirements`) is never changed. The
AI move clears the lead tag, like a manual status change.

Independent of the Processor Board (its results are not used).

## How it works
- Migration `supabase/migrations/20261231001200_ai_job_in_progress.sql`:
  `leads.status_source` + trigger (only the finish function can stamp `ai`; any other
  status change clears it), private `job_start_config` (Off / On, installs **On**) and
  `job_start_queue`, `claim_job_start_checks` / `finish_job_start_check`
  (service_role), `job_start_monitor` (Admin/Processor: status, accept, check again;
  Admin only: Off/On with a reason), `dispatch_job_start_monitor` (pg_cron).
- Edge Function `job-start-monitor` (`_shared/job-start.ts`, `_shared/job-start-handler.ts`):
  reads the technician's chat (his number) and the customer's chat (linked to the lead,
  or the customer's number) from the claim — texts and speaker-attributed call lines,
  since the day before the lead was created — and asks the AI (gpt-4o-mini, strict
  JSON). The AI cites items by id; the worker copies the exact words.
- **SQL is the authority:** every quote must be found in that person's own text or
  call line in that person's chat. Our team's words, call summaries and unattributed
  transcripts never count. A problem the AI cannot quote → "needs review", no move.
- Checks run when a started job was never checked, or its chats have newer activity
  (5-minute cron, at most 5 jobs per call, 300 AI checks a day, 15-minute cooldown on
  provider 429). Unchanged chats cost nothing.
- Who sees it: Admin and Processor (technician chats are hidden from CS Admin / CS).
  The **AI** badge on lead cards is visible to everyone who sees the lead.

## Apply / deploy (separate approvals, in order)
1. Apply the migration (manual; `supabase migration list` first).
2. Deploy Edge Function `job-start-monitor` (`verify_jwt = false`, cron secret
   `JOB_START_MONITOR_CRON_SECRET`; uses `OPENAI_API_KEY`, `SUPABASE_SERVICE_ROLE_KEY`).
3. Vault entry `job_start_monitor_cron_secret` = the same secret
   (`schedule_monitor_project_url` is reused), then run
   `supabase/manual/job_start_monitor_cron.sql`.
4. Regenerate `src/integrations/supabase/types.ts` (removes the `as never` rpc cast in
   `src/lib/job-start-monitor.ts`).
5. Publish the CRM. Donut: no counterpart (Donut does not change saved lead statuses).

Turn it **Off** in Notifications > AI Job in Progress at any time (audited).

## Verification
- Isolated SQL: `node scripts/test-job-start-db.mjs <PGlite dir>` runs
  `supabase/tests/165_ai_job_in_progress.sql` (37 checks, migration applied twice).
- Unit/component: `src/lib/job-start.test.ts`, `src/lib/job-start-monitor.test.ts`,
  `src/components/notifications/JobStartMonitorPanel.test.tsx`,
  `src/components/leads/AiStatusBadge.test.tsx`, `src/lib/lead-optional-columns.test.ts`.
- Not verified locally: the real AI's judgement on production chats, deployed cron,
  Edge Function, RLS. Watch the panel for the first days and turn it Off if wrong.

## Limits
- Timezone: appointment start is read in America/New_York for every lead.
- Reads only chats stored by the Quo webhook (last 80 events per side). A technician
  using a personal phone gives no technician evidence (customer side can still count).
- A tech chat covers many jobs; the AI is given the technician's other recent jobs to
  ignore, but a mix-up is possible. Both sides are needed for an automatic move.

## Rollback
See the migration footer: turn Off, unschedule the cron, drop the functions/tables,
trigger and (optionally) the column. Do not bulk-revert statuses.
