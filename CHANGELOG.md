# Changelog

Release history for Marshmallow. One entry per **published** release, newest first.
Added by the Admin at the Publish step — see `docs/RELEASE_PROCESS.md`.

Format per entry:

```
## YYYY-MM-DD — <short title>  (PR #<n>)
- What shipped: <plain-language summary>
- Tested by: <Tester name>
- Published by: <Admin name>
```

---

## Unreleased
<!-- Staged on main / preview but not yet Published to users. Move to a dated entry on Publish. -->
- AI model ready to switch (2027-01-02): OpenAI stops `gpt-4o-mini` on 14 January 2027. One Edge Function setting (`AI_MODEL`)
  now moves every live AI feature to a new model without a deploy. Until it is set, nothing changes. Steps:
  `docs/OPENAI_MODEL_SWITCH.md`.
- Less AI use (2026-12-31, functions deployed and migrations applied the same day): technicians without a phone number were sent to AI
  again every 15 minutes because their check was never saved; it is saved now. **Refresh AI Status** skips
  chats without new messages. AI Job in Progress waits 10 minutes after a new message, so a burst is read
  once (migration `20261231003700`). Every AI call's feature, model and tokens are logged, never customer
  text (migration `20261231003600`).
- Leads page (2026-12-30): a card now updates as soon as its lead changes. Before, a lead that stayed on
  screen (for example in a search) kept its old status and tag until the page was reloaded. The new-schedule
  hover notes show each date on its own line, without repeats, on a solid background.
- Quote Approved – Awaiting (2026-12-30): new status for jobs whose quote was approved after the
  technician's visit. CS, CS Admin and Admin set it with one **Quote Approved** button. Donut 1.8.3 shows
  it. Migration `20261231003400` applied and `google-sheets-sync` deployed 2026-12-30.
- Customer Require New Schedule notes (2026-12-30): hovering over the tag shows the date and time the
  customer wants, who (or AI) set it and when, a note, and the customer's words. Migration
  `20261231003500` applied and `schedule-confirmation-monitor` deployed 2026-12-30.
- Payment method and visible paid amount (2026-12-26): Paid / Partial Paid now records how the
  technician paid (Zelle, Venmo, Cash App or Other; record only, no money is sent). The amount and
  method show on the lead card, lead page, drawer and payment queue. The paid amount is read-only
  after saving. Migration `20261231003200_payment_method.sql` applied to production 2026-12-26 (harness 184: 7 PASS).
- Urgent AI status job fixed (2026-12-26): `refresh-urgent-statuses` read only the first 1,000 saved
  statuses and put every id in one URL, which was refused (HTTP 400) on every run. Cancelled leads kept
  old labels (102 on 2026-12-26) and some unchanged urgent chats could be sent to AI again. Reads are now
  bounded, failures are reported, and a failed chat read no longer overwrites labels with "Needs Review".
  Edge Function **awaiting deployment**; no migration.
- Customer # series saved (2026-12-26): Copy Technician Message suggests the technician's next
  Customer #, and saves the number with the schedule that was copied. It shows on the lead card, page
  and drawer, in search (`#5`, `#5 John`), the export and the activity log, and warns when the schedule
  changes afterwards. All technician messages now use one schedule wording, and the Reminder says
  today, tomorrow or the date. New jobs only. Migration `20261231003300_customer_series_number.sql`
  applied to production 2026-12-26 (harness 186: 7 PASS).
- AI approvers (2026-12-10, manager request): AI Job in Progress alerts (Job in Progress
  suggestion, Payment Pending approval) go only to the chosen **AI approvers** (default: every
  Admin; Admin picks them in Notifications > AI Job in Progress, with a reason), and only they can
  accept them. Processors still move jobs by hand. Migration `20261231002500_ai_job_approvers.sql`
  (harness 172) — applied to production 2026-12-10 (approvers: Ibraheem, Kashif Testing).
- Schedule timetable: job blocks are solid status colours (no gradient), matching the status
  badges. "Customer Require New Schedule" tag pill is solid orange in light and dark mode
  (2026-12-12: the earlier soft tint looked brown on the dark lead card).
- AI Job in Progress accuracy fix (2026-12-09): review found 4 of 9 AI moves correct (bare "Ok"
  replies counted as the customer confirming). Mode set to **Trial** (`20261231002200`). Customer
  rule fixed (acknowledgements, deliveries and replies to our own announcements never count; words
  from the appointment day on) and every Trial result is a person's approval: "Move to Job in
  Progress" or, when the technician says completed, "Move to Payment Pending"
  (`20261231002300` + Edge Function `job-start-monitor`). The office fixes the wrong leads by hand.
- AI tag hover card (2026-12-09): the AI tag now also sits next to the status pill at the top
  of the lead card. Hover, focus or tap opens "AI decision": from -> to, why, the customer's /
  technician's words the AI relied on, when, and the last AI check (Admin/Processor; other roles
  see the short reason only). Read on first open via the new read-only `job_start_monitor`
  action `explain` (migration `20261231002100`, applied 2026-12-09). Donut 1.7.9: report list shows
  every status by its CRM name (no more "Default" for Job in Progress / Payment Pending) with
  the same AI tag.
- AI Job in Progress resumes (2026-12-09 decision): customer confirms -> Job in Progress (AI);
  technician only -> AI suggestion pop-up for Admin/Processor with "Move to Job in Progress";
  technician says the job is completed -> Payment Pending (AI tag, log, pop-up). Alerts close
  themselves when the lead moves on. 2026-12-09: migrations `20261231001900` and `20261231002000`
  applied (mode On; OpenAI checks resumed) and Edge Function `job-start-monitor` deployed.
  CRM Publish still needed for the pop-up and AI tags. No Donut change. See `docs/AI_JOB_IN_PROGRESS.md`.
- Overload alert: swap alone no longer raises "Database load warning" (it sits ~30% of RAM even
  when idle). Swap now counts only when memory is also low (≤ 20% free) or the disks are waiting.
  Database-only change: migration `20261231000700`; no CRM publish or Donut update needed.
- CX/Tech updates, schedule-monitor settings, Copilot settings and Quo webhook ingestion: a stale or
  conflicting save now fails once with its refresh message instead of risking the same endless
  server retry. Needs Edge Functions cx-update-requests, workflow-inbox and marshmallow-copilot
  deployed and the CRM published, then migrations `20261231000400`, `000500` and `000600`.
  2026-11-23: migrations applied and Edge Functions cx-update-requests and workflow-inbox deployed;
  marshmallow-copilot (paused) not redeployed; CRM Publish still needed for direct CX/Tech saves.
- Payments: a stale "record payment" no longer makes the server retry it forever (one call
  looped ~once a second for 23 hours on 2026-11-21/22). The user now gets the "Lead status
  changed. Refresh" message once. Needs migration `20261231000300`; no CRM or Donut change.
- AI schedule confirmation: a customer text confirming the schedule moves a Waiting for CX for
  schedule confirmation lead to Ready to schedule (marked AI) and notifies CS, CS Admin, Admin
  and Processor with the job details. Needs migration `20261130000000`, worker deployment and an
  Admin turning it on.
- AI schedule confirmation also starts on our texts, calls, call transcripts and summaries, and
  accepts the customer's words on a call (migration `20261201000000`).
- Donut 1.7.1 (documentation only): the extension's README now matches how Donut works;
  no behavior change. Users only need to reload it when convenient.
- AI urgent features: form-only urgent auto-correction (per-fix Apply/Dismiss, entry gated
  until all fixes resolved), AI status labels + refresh on the Urgent Leads screen (Address
  column removed), and AI cancellation-reason suggestions with a visible approval trail.
  Branch `m.kashif/ai-features`.
