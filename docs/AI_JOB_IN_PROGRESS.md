# AI Job in Progress (2026-12-04)

## Verified evidence and Trial approvals (2026-12-21, pending rollout)

- **Trial** still only suggests. Admins can select **On** and choose each automatic
  move independently. One-sided contact always needs approval. Existing production
  settings, lead statuses, appointment windows, and role gates are preserved.
- A technician reaction, future call, office conversation, or preparation for an
  estimate cannot prove customer contact. “Almost done” supports **Job in
  Progress** only. A bare “Done” needs a direct, same-job completion question.
  For mixed technician updates, the worker separates named job clauses; a newer
  verified problem holds a move. The model still proposes evidence and SQL still
  owns the transition.
- Each new result records the saved Quo message ID, speaker side, timestamp and
  cited words. The notification and panel send the check's token when accepting
  or rejecting. New messages, a changed appointment or eligibility can require
  a fresh check. History retains **Approved**, **Rejected**, or **Superseded**
  even if someone read the alert first. Admin independent reviews require a note
  and are separate from the workflow approval and status history.
- The worker stays on the existing cron, rate limit and queue. Source verification
  is by message ID; notification metadata is joined only on the existing page.
  There are no new frontend requests, subscriptions or polls. The private log
  stores bounded evidence and one indexed token per new check. Synthetic replay
  and isolated SQL verify behaviour; no production accuracy, load or savings
  estimate was made. The Donut status badge still reads committed CRM status and
  provenance; Donut has no native approval or accuracy UI.

After separate approval, compare the linked migration history with the repo and
apply `supabase/migrations/20261231003000_job_start_verified_evidence.sql` on
Marshmallow (`kxiqholnmhkwhdkhtopp`). This retires unbound approval alerts and
requeues still-eligible old checks at the existing limits. Deploy `job-start-monitor`
with the SQL change, then publish the CRM. Old worker builds cannot publish new
checks once the migration is applied; close that rollout window promptly. Recheck
Trial mode, approver access, and a signed-in approval against the live deployment
before using automatic mode. Donut does not need a new ZIP. Rollback steps are
in the migration footer; do not reopen unbound alerts.

Local verification: `node scripts/test-job-start-db.mjs <PGlite directory>` applied
the migration twice and passed all 21 checks in harness 175 after the older
harnesses. The same 24 synthetic wording cases had six mismatches on rules v3
and none on v4. The mocked Playwright `Job Start AI:` test exercised the Trial
panel, refusal of a stale approval, and the subsequent approval of the refreshed
check. No signed-in production workflow was exercised.

## Tech Conversate Cx, work started, Processors approve (2026-12-19)
**Backend applied/deployed 2026-12-19.** Migration
`supabase/migrations/20261231002900_tech_conversate_cx_status.sql` applied to production
`kxiqholnmhkwhdkhtopp` after migration-history comparison and a dry run confirmed it was the
only pending migration. Edge Functions deployed: `job-start-monitor` v12 (rules version 3),
`processor-board-daily` v24 / `processor-board` v36 (shared `PROCESSOR_ACTIVE`), and
`google-sheets-sync` v51 (status label). Existing JWT gateway settings preserved.
Read-only verification: all **8/8 Processors selected and effective approvers**, all 3 Admins
effective through the unchanged default (none selected), mode still **Trial**, configuration
`changed_at` unchanged, existing five-minute cron active. Client finish access and anonymous
monitor access denied; calls, rain and emergencies do not count as work started.
Unauthenticated POSTs to all four deployed functions returned 401.
Read-only RPC checks under `authenticated` with existing user claims: Admin status returns
8/8 enabled Processor options; Processor status allows approval but denies configuration
and hides approver options. These are database role checks, not signed-in browser tests.
PR #135 was merged by the repository owner at 10:15:55 UTC; main validation and the Vercel
deployment status passed. Donut 1.8.2 still requires manual installation and CRM/Quo tab
reloads. Signed-in browser workflow and real AI judgement were not verified.
Isolated SQL harnesses 165–174 passed (including 45 checks in 174; migration applied twice).
No write-based harness was run against production.
An excluded CS Admin's read-only monitor request was refused with SQLSTATE 42501.

Efficiency review: UI/hooks/cache, database/RLS, realtime, background jobs and Donut reuse
the existing reads, queue, batches, cadence and shared authority; no new poll, channel,
job, index or attachment download was introduced. API/check-log payloads add bounded
work-start evidence and the existing status response includes Processor selections.
Storage/bandwidth includes the added check-log fields and already-packaged Donut release.
No production usage or billing before/after measurement was made; no savings are claimed.

Manager's request: a call is not work. Many jobs where the customer said "he called me" never
started (rain, a death in the family, another emergency), yet the AI had moved them to Job in Progress.

| What the chats show | Result |
| --- | --- |
| The **technician and the customer both** say they talked | Scheduled -> **Tech Conversate Cx** (teal; automatic in mode On when ticked), AI marker, `ai_tech_conversate` alert |
| Only **one side** says it (60%) | No move. `ai_conversate_suggestion` approval: Move to Tech Conversate Cx |
| The technician or the customer says the **work has started** ("arrived", "I'm here", "on site", "he is here", "working on it") | Scheduled or Tech Conversate Cx -> **Job in Progress** (automatic when ticked), else `ai_job_suggestion` approval |
| The technician says the job is **completed** | -> Payment Pending (unchanged; now also from Tech Conversate Cx) |
| A problem (no answer, no-show, cancel, postpone, incl. rain or an emergency) | Nothing moves, no alert (unchanged). A red "Job delayed" flag was proposed and **dropped** on 2026-12-19 |
| A call, "on my way", a time agreed, a plan, a question | Never work started |
| Work started after a reported problem ("rain stopped, I'm here") | Never automatic: approval, "A problem was reported before it." |

- **Order:** Scheduled -> Tech Conversate Cx -> Job in Progress -> Payment Pending. A Job in Progress
  lead is only checked for a completion; a Tech Conversate Cx lead for work started or a completion.
  Tech Conversate Cx is checked for 7 days after the appointment (like Scheduled).
- **Approvers:** the chosen Admins (none ticked = every Admin) plus the **Processors switched on**
  (Notifications > AI Job in Progress > AI approvers: one on/off switch per Processor, Admin only,
  with a reason, audited). Once, when the migration was applied, every Processor then existing was
  switched on; a Processor added later starts off. Approvers get every AI pop-up (Tech Conversate
  Cx, Job in Progress, Payment Pending) and can Accept or mark "AI is wrong"; a switched-off
  Processor still sees the panel but gets no pop-up and cannot accept. Settings stay Admin-only.
- **Status access:** Admin, Processor and CS Admin can set Tech Conversate Cx by hand (same as Job in
  Progress). Visible to every role that sees Scheduled (RLS is exclusion-based, unchanged); OPR and
  OPR Admin keep only Urgent Job. No database status allowlist exists for these statuses (unchanged).
- "Work started" wording is checked three times: the AI (`work_started`), the worker (`isStartedWording`)
  and SQL (`marshmallow_private.job_start_started_wording`), kept equal by a test. The quote must be
  that person's own words from the appointment day on; a technician line must be about this job.
- **Old results:** decision `confirmed` (pre-2026-12-19 "customer confirmed") can only be accepted to
  Tech Conversate Cx now. Jobs the AI already moved to Job in Progress keep their AI marker; their
  hover card quotes the real words. No data is changed by the migration.
- Mode is unchanged by the migration (Trial / On as set). New automatic rule `auto_tech_conversate`
  defaults to yes (used only in mode On). Scorecard gates: Tech Conversate Cx (both sides talked)
  >= 15 judged, 0 wrong; Job in Progress (work started) >= 15 judged, 0 wrong.
- **Apply / deploy** (each a separate approval): `supabase migration list`; apply `20261231002900`;
  deploy `job-start-monitor`, `processor-board-daily`, `processor-board`, `google-sheets-sync`; merge
  the CRM (Vercel); users install Donut 1.8.2 and reload Quo/CRM tabs. Old worker + new SQL: no
  started / both-sides claims arrive, so only completions and one-side suggestions happen (nothing
  wrong moves). New worker + old SQL: extra fields are ignored and the old rules apply.
- **Verify:** `node scripts/test-job-start-db.mjs <PGlite dir>` runs 165-174 (174: 45 checks, migration
  applied twice); `src/lib/job-start.test.ts` (wording parity, worker), `job-start-monitor.test.ts`,
  `ai-job-alerts.test.ts`, `AiJobStatusPopup.test.tsx`, `JobStartMonitorPanel.test.tsx`,
  `extension-lead-status.test.ts`. Not verified locally: the real AI on production chats, deployed
  RLS, cron and Edge Functions.
- **Rollback:** see the migration footer. Mode Off at any time. Leads already in Tech Conversate Cx
  must be moved by a person (reviewed plan) before the CRM stops showing the status.

## Trial review fixes: check log, accuracy score, noise (2026-12-11, applied)
**Applied 2026-12-11:** migration `20261231002800` pushed (`supabase migration list`
showed it as the only pending one), verified read-only (log table with RLS, judge
trigger, mode still **Trial**, automatic moves default yes); Edge Function
`job-start-monitor` deployed with rules version 2 (unauthenticated call → 401).
CRM UI goes live when the branch is merged to main (Vercel).
Read-only review of the Trial (2026-12-11): Payment Pending completions 4/4 right but
about half of the office's moves missed; of 14 AI moves 5 right, 5 wrong, 4 weak; trial
gates 2 of 5. Noise found: each new check overwrote the last (no history, no measure);
the shown "AI note" contradicted the counted result (26/45 Nothing yet, 11/15
suggestions); technician lines not tied to the job when the details message was older
than the last 80 events; old problems kept blocking; results stayed after the office
moved the job. Manager actions (done by the manager): Recording On, Trial review
extended to 2026-12-18, stale Scheduled leads cleaned up.

**Migration** `supabase/migrations/20261231002800_ai_job_check_log_and_noise_fixes.sql`
and **Edge Function** `job-start-monitor` with rules version 2. Business rules unchanged: the AI never sets Paid, Partial Paid or
Cancelled, never writes the agreed schedule, a problem stops every automatic move,
Trial moves nothing, approvals stay with the AI approvers.

- **Check log** `marshmallow_private.job_start_check_log`: one row per AI check
  (decision, score, the quotes and their message times, claims the AI made and why
  each was not counted, mode, rules version, model). Private (RLS on, no grants).
- **Judged by what happens next**: an approver's Accept or the new **AI is wrong**
  (panel and pop-up; optional note; never changes the status), otherwise the lead's
  next status change by a person (trigger `leads_job_start_judge`, AI moves skipped,
  never blocks the status change). A result the office overtook is marked superseded.
- **Scorecard** (Admin only, Notifications > AI Job in Progress > AI accuracy): per
  decision right / wrong / missed / waiting, and advisory go-live gates per rule —
  automatic Payment Pending needs ≥ 20 judged, 0 wrong and ≥ 60% of the office's
  moves caught; automatic Job in Progress (customer confirmed) ≥ 15 judged, 0 wrong.
  Technician-only results always stay suggestions. Read on demand only.
- **Per-rule automatic moves** in mode On (Admin, with a reason, audited): Job in
  Progress when the customer confirms, Payment Pending when the technician says
  completed. Both default to yes (the old meaning of On). An unticked move goes to
  the AI approvers. A completion said after a reported problem always waits.
- **Noise fixes**: the shown reason is the counted result, the AI's own sentence is
  shown apart ("AI's own note (not the result)"); completion wording judged per
  sentence (a condition elsewhere no longer vetoes "Job completed"; "sent your cut"
  counts; "done by another company" does not); a technician message used for two
  jobs within 14 days is refused; the office's details message is found even when
  older than the last events, and "Customer # N" tags / "job #7" references follow
  the right job; a technician problem not tied to this job asks a person to check
  instead of blocking; problems count from the day before the appointment; "I'll
  call the customer" is a plan, and a customer's "you texted me" means our office.
  Phones and addresses of other jobs are used by the worker only, never sent to the AI.

Apply / deploy (each a separate approval, in order): `supabase migration list`, apply
002800 (manual or `supabase db push` with approval), deploy `job-start-monitor`, merge
the CRM. Old worker + new SQL is safe (missing fields read as empty); new worker + old
SQL also works (extra fields ignored). No Donut change (see parity).

Verification: harness `supabase/tests/173_ai_job_check_log.sql` (32 checks) and 172
re-run after 002800, via `node scripts/test-job-start-db.mjs <PGlite dir>`; offline
rule replay `npx vite-node scripts/evaluate-job-start-rules.ts -- [cases.json]`
(synthetic `scripts/fixtures/job-start-rule-cases.json`, gate test
`src/lib/job-start-eval.test.ts`); `src/lib/job-start.test.ts` (SQL/TS completion
wording parity). Not verified locally: the real AI on production chats, deployed RLS,
cron and Edge Function.

Rollback: see the migration footer (re-apply the 002500 `finish_job_start_check` and
`job_start_monitor`, drop the trigger, log table and helpers). Mode Off at any time.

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
