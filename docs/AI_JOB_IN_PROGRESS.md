# AI Job in Progress (2026-12-04)

## Resume with suggestion alerts and Payment Pending (2026-12-09, live)
**Applied 2026-12-09 (~11:56 UTC):** migration `20261231001900` applied and verified, Edge
Function `job-start-monitor` deployed (v8, `verify_jwt=false`, unauthenticated call → 401),
migration `20261231002000` applied (mode **On**, audited); both recorded with
`supabase migration repair --status applied`. Still needed: Lovable **Publish** for the
pop-up and AI tags in the CRM (until then alerts appear only in the notification bell/page).
Manager's decision: turn the check back on with these rules.

| What the chats show | Result |
| --- | --- |
| The **customer** confirms the technician contacted them | Lead → **Job in Progress** automatically, **AI** marker, Job in Progress alert says "AI moved …" |
| Only the **technician** confirms contact | No move. Admin and Processor get an **AI suggestion** pop-up (AI tag, technician's words, **Move to Job in Progress**, Open lead, Dismiss) |
| The **technician** says the job is **completed** ("job done", "finished", "all set") | Lead → **Payment Pending** automatically (from Scheduled or Job in Progress), **AI** marker, activity log "AI Payment Pending" quoting him, AI pop-up for Admin and Processor |
| "Almost done", "done for today, coming back", "will finish", a question, our team's or the customer's words | Never a completion |
| A verified problem from either side | Nothing moves |

- Job in Progress leads are checked for a completion for **14 days** after the appointment
  (Scheduled leads: 7 days, unchanged). Pending cancellation / payment / quote approval still
  blocks everything. The agreed schedule is never written. AI never sets Paid, Partial Paid or
  Cancelled.
- Alerts close themselves: the suggestion when the lead leaves Scheduled (or a later check no
  longer suggests it); the Payment Pending alert when the lead leaves Payment Pending. The same
  suggestion is not re-sent after someone dismisses it.
- The completion wording is checked three times: the AI's answer, the worker
  (`isCompletedWording` / `techCompleted` in `_shared/job-start.ts`) and SQL
  (`marshmallow_private.job_start_completed_wording`), and the quote must be the technician's own
  text or call line in his chat from the day before the appointment on.
- Files: migration `supabase/migrations/20261231001900_ai_job_status_resume.sql` (rules,
  alerts, panel), `supabase/migrations/20261231002000_resume_ai_job_in_progress.sql` (mode On,
  audited), Edge Function `job-start-monitor` (asks for `tech_completed`), CRM pop-up
  `src/components/notifications/AiJobStatusPopup.tsx`, AI tag on the Job in Progress pop-up and
  for AI Payment Pending on lead cards.
- **Apply order** (each step separately approved):
  1. `npx supabase db query --file supabase/migrations/20261231001900_ai_job_status_resume.sql --linked`
  2. `npx supabase functions deploy job-start-monitor --project-ref kxiqholnmhkwhdkhtopp --use-api`
  3. `npx supabase db query --file supabase/migrations/20261231002000_resume_ai_job_in_progress.sql --linked`
     (OpenAI checks start again: gpt-4o-mini, at most 300 a day.)
  4. Lovable **Publish** (pop-up and AI tags).
- Verify: `SELECT mode FROM marshmallow_private.job_start_config;` → `on`; watch
  Notifications > AI Job in Progress and leads with the **AI** marker for the first days.
  Stop at any time: Mode **Off** (audited) or re-apply `20261231001800`.
- Tests: `node scripts/test-job-start-db.mjs <PGlite dir>` now also loads the notification
  migrations and runs `supabase/tests/169_ai_job_status_resume.sql` (42 checks);
  `src/lib/job-start.test.ts`, `src/lib/ai-job-alerts.test.ts`, `src/hooks/useAiJobAlerts.test.tsx`,
  `src/components/notifications/AiJobStatusPopup.test.tsx`, `JobStartMonitorPanel.test.tsx`,
  `AiStatusBadge.test.tsx`, `src/lib/job-start-monitor.test.ts`.
- Rollback: see the footer of `20261231001900`. Do not bulk-revert statuses.

## On hold (2026-12-08)
- **Mode Off** to save AI credits. Migration
  `supabase/migrations/20261231001800_hold_ai_job_in_progress.sql` set it (it was **On**,
  automatic) and wrote the usual `job_start_monitor_configure` audit line.
- While Off: the dispatcher returns before calling `job-start-monitor` and the worker
  claims nothing, so no OpenAI call is made and no lead is moved by AI. Processors move
  jobs to Job in Progress by hand. Leads already moved keep their **AI** marker.
- The trial review dates below are paused with it.
- **Resume:** Admin, Notifications > AI Job in Progress > Mode **Trial** (or **On**),
  with a reason. No code or deploy is needed.

## Current state (production, 2026-12-04)
- Migrations `20261231001200` and `20261231001300` applied; Edge Function
  `job-start-monitor` deployed; secret + Vault entry set; cron `job-start-monitor`
  every 5 minutes is active.
- Mode: **Trial** — AI checks and suggests, it never moves a job. A person moves a
  suggested job with **Move to Job in Progress**. Switch to **On** (automatic when the
  customer confirms) only after the trial results have been reviewed.
- **Rule change (2026-12-07, manager's decision):** the customer's confirmation decides.
  Technicians sometimes say they are going and then do not go, so a technician's word
  alone is only a suggestion. Migration
  `supabase/migrations/20261231001500_ai_job_in_progress_customer_rule.sql` (SQL only; the
  Edge Function is unchanged), applied 2026-12-07. Results recorded before then use the old rule.
- Incident: the first live run (mode On, original rules) moved **LD-SN7G3J** and
  **LD-0DH2CC** on quotes that were not contact confirmations (a payment question,
  a first enquiry, a technician line about another job). Both were restored to
  Scheduled within minutes with a correction entry in the lead history; their earlier
  lead tag was not recorded and stays empty. Stricter rules followed (below).

## Trial review and go-live (reminder)
| Date | Step |
| --- | --- |
| 2026-12-04 | Trial started (AI suggests only; nothing moves by itself). |
| 2026-12-07 | Mid-trial check (day 3): open Notifications > AI Job in Progress, look at every result, note wrong ones. |
| **2026-12-11** | **Trial review (day 7) — decide whether to switch to On.** |
| 2026-12-18 | If the review was not passed: second review after the fixes (another 7 days). |

During the trial, Processors move jobs as usual. For each AI result they agree with,
use **Move to Job in Progress** from the panel. That records the decision and shows
whether the AI was right.

**Switch to On only when all of these hold at the review:**
1. At least **30 Scheduled jobs** were checked during the trial.
2. **Zero wrong "customer confirmed" results** (decision `confirmed`; checked after the
   2026-12-07 rule was applied): every one would have been a correct move.
   This is the case that becomes automatic, so one mistake means not ready.
3. At least **9 of 10 suggestions** (technician only) were right.
4. No result used a quote from another job or another customer.
5. The worker ran without repeated failures (panel: no "AI check unavailable" pile-up,
   AI checks per day well under 300).

**Going live (Admin, 2 minutes):** Notifications > AI Job in Progress > Mode **On**,
reason e.g. "Trial reviewed on 2026-12-11: N jobs, 0 wrong". For the first 3 days after
going live, check the panel and the leads with the **AI** badge once a day. If any job
was moved wrongly, set Mode **Off** at once (it always works), put the lead back by hand,
and report it with the job ID.

**If the review is not passed:** keep Trial, send the wrong job IDs with what was wrong,
the rules are tightened, and review again 7 days later.

## Business rule
After a job is **Scheduled**, CS asks the customer whether the technician contacted
them, and the Processor asks the technician whether he talked with the customer.

| What the chats show (after the appointment start) | Result |
| --- | --- |
| The **customer** confirms the technician contacted them (called, came, arrived, working, done), with or without the technician (score 100) | Lead moves to **Job in Progress** automatically, with an **AI** marker (`leads.status_source = 'ai'`) |
| Only the **technician** confirms (score 60) | Suggestion in Notifications > **AI Job in Progress**; Admin or Processor clicks **Move to Job in Progress** |
| A problem from either side (tech cannot reach the customer / declines; customer says no-show, cancels, reschedules, holds) | Nothing changes; shown as a problem |
| Nothing from either side | Nothing changes; re-checked when a new message or call arrives |

Modes: **Off** / **Trial** (record + suggest only) / **On** (automatic when the
customer confirms). Admin changes it in Notifications > AI Job in Progress with a reason.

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
- **Stricter evidence (after the incident):** a technician line counts only when that
  part of the technician chat is about this customer (last customer named: name, job
  ID or street) and says he reached the customer or the job; a customer line counts
  only when it says the technician called / came / is working, or is a short "yes"
  right after our team asked exactly that. Questions, first enquiries, requests about
  the coming visit ("call me when you're on the way") and bare job acceptance
  ("Confirm") never count. Both quotes must be from the day before the appointment on.
- **SQL is the authority:** every quote must be found in that person's own text or
  call line in that person's chat. Our team's words, call summaries and unattributed
  transcripts never count. A problem the AI cannot quote → "needs review", no move.
- Checks run when a started job was never checked, or its chats have newer activity
  (5-minute cron, at most 5 jobs per call, 300 AI checks a day, 15-minute cooldown on
  provider 429). Unchanged chats cost nothing.
- Who sees it: Admin and Processor (technician chats are hidden from CS Admin / CS).
  The **AI** badge on lead cards is visible to everyone who sees the lead.

## Accuracy review, Trial and approvals (2026-12-09)
Read-only review of every lead the AI had moved: **4 of 9 correct** (LD-QAQF5I, LD-GZ73MF,
LD-YWA642 to Job in Progress; LD-LNMGGV to Payment Pending). The customer rule had accepted bare
acknowledgements of our own messages ("Ok", "Ok thx", "Okay, great!", "Ok.") and "Amazon arrived
late" as "the customer confirmed the technician contacted them": LD-AYNEXA and LD-GNB96B were
moved although the technician had not come (LD-2ULFEK, LD-6ALMAY, LD-LP6GJV on weak evidence).
The office fixes those leads by hand.
- `20261231002200_ai_job_trial_after_review.sql` (applied 2026-12-09 13:05 UTC): mode **Trial**,
  audited. Nothing moves automatically.
- `20261231002300_ai_job_customer_rule_and_trial_approvals.sql` + Edge Function `job-start-monitor`:
  - a customer quote never counts when it only acknowledges (`job_start_acknowledgement_only`, same
    list as `isAcknowledgementOnly` in `_shared/job-start.ts`, kept equal by a test);
  - coming / arriving / being there / working needs the technician as the subject ("he", "your
    guys", "the tech"), so deliveries do not count;
  - a short "yes" counts only after our **question** about contact, never after our announcement;
  - the customer's words must be from the appointment day on;
  - **Trial approvals** for Admin and Processor (pop-up + Notifications > AI Job in Progress):
    customer confirms / technician only -> "Move to Job in Progress" (`ai_job_suggestion`);
    technician says completed -> "Move to Payment Pending" (`ai_payment_suggestion`, new). The
    approval is the person's move (no AI marker), logged, re-checked by the server (status, result
    not applied/accepted, target the pop-up showed); CS is refused. Alerts close themselves when the
    lead's status changes.
- Harness `supabase/tests/171_ai_job_customer_rule_trial_approvals.sql` (23 checks) reproduces the
  review's wrong cases.
- Going back to **On** is a manager decision after Trial results look right (Admin: Mode On with a
  reason).

## AI approvers (2026-12-10)
Manager request: "take approvals from me only for Job in Progress, Payment Pending". Before, every
AI alert went to every Admin and Processor (2 Admins + 9 Processors on production) and any of them
could accept.
- `20261231002500_ai_job_approvers.sql` (**applied 2026-12-10**; verified read-only: approvers Ibraheem and Kashif Testing, mode Trial, 0 open AI alerts for non-approvers): `job_start_config.approver_ids`; `ai_job_approvers()` =
  the chosen people who are still Admin or Processor, else **every Admin** (production today:
  Ibraheem and Kashif Testing). `finish_job_start_check` sends `ai_job_suggestion`,
  `ai_payment_suggestion`, `ai_payment_pending` and the AI "[Reminder] Job in Progress" to them
  only; `job_start_monitor` `accept` refuses everyone else (42501); new action `approvers` (Admin
  only, reason, Admins/Processors only, audited `job_start_monitor_approvers`) closes the open AI
  alerts of people taken off; `status` adds `can_approve`, `approvers`, `approvers_default` and,
  for Admin, `approver_options`. Applying it closes the AI alerts already sent to non-approvers
  (notifications only). The status trigger's own Job in Progress alert, manual status changes,
  mode (Trial) and the AI rules are unchanged. No Edge Function change.
- CRM: Notifications > AI Job in Progress shows "AI approvals: …"; Admin ticks approvers (none =
  every Admin) with a reason; non-approvers see "Waiting for the AI approver" instead of the
  Move button. The pop-up needs no change: non-approvers get no AI alerts.
- Harness `supabase/tests/172_ai_job_approvers.sql` (28 checks, isolated runner).
- Rollback: see the migration footer.

## AI tag and hover card (2026-12-09)
The AI tag (`AiStatusBadge`) shows next to the status pill at the top of the lead card and next
to the status dropdown, in the Job in Progress pop-up and in the panel. Hover (150 ms), keyboard
focus + Enter/Space, or a tap opens **AI decision**:
- every role: the status, and why ("the customer confirmed the technician contacted them" /
  "the technician said the job is completed");
- Admin and Processor: the move (from -> to), the customer's / technician's words from the AI's
  own log line, when, the last AI check, and a link to Notifications > AI Job in Progress.
The details come from `job_start_monitor` action `explain` (migration
`20261231002100_ai_status_explain.sql`, applied 2026-12-09 and smoke-tested on production: Admin explained, CS refused): read-only, same caller (Admin/Processor) and scope
(`workflow_job_visible_to`) checks as the panel, only the AI's own line for the *current* status
(`details.set_by = 'ai'`); corrections and person-made moves are never shown as AI decisions.
The CRM reads it only when a card is opened (TanStack Query key
`["ai-status-explain", user, lead, status]`, 5 min fresh), so lead lists make no extra requests.
Before the migration is applied the card shows "Details are unavailable right now" plus the
short reason. Harness: `supabase/tests/170_ai_status_explain.sql`.
Donut 1.7.9 (`lead-status.js`) shows the same tag with the short reason in its report list.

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
  `supabase/tests/165_ai_job_in_progress.sql` (37 checks) and
  `166_ai_job_in_progress_trial.sql` (8 checks) and
  `167_ai_job_in_progress_customer_rule.sql` (12 checks), migrations applied twice.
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
  ignore, but a mix-up is possible. The technician's side never moves a job alone.

## Rollback
Customer rule only: set Mode to Trial or Off, then re-apply the `finish_job_start_check`
section of `20261231001300_ai_job_in_progress_trial.sql` (see the 001500 footer).
See the migration footer: turn Off, unschedule the cron, drop the functions/tables,
trigger and (optionally) the column. Do not bulk-revert statuses.
