# AI decision training (2026-12-07)

Goal: before more status and tag changes are handed to AI, learn how the office
team decides. About one month of recording plus past history, then rules are
proposed for Trial one by one.

## What is built (this step)
- Migration `supabase/migrations/20261231001600_ai_decision_training.sql`
  (**not applied yet**; apply only with approval).
- Every status or tag change on a lead is saved as a decision example
  (`marshmallow_private.ai_decision_examples`): from → to, human / ai / system,
  who (user and role), when, and a small snapshot (status, tag, service, schedule,
  has a technician, lead age). No names, phones, addresses or chat text. The chats
  are found later from the lead and the time.
- Manual **tag** changes were not recorded anywhere before. They are now.
- A change undone within 48 hours marks the earlier one as undone. It is never
  used as a lesson. An AI change undone by a person counts as a wrong AI decision.
- Shadow predictions (`ai_shadow_predictions`): what AI would have done. Nothing
  is applied. The next change a person makes on that lead judges it (agreed or
  disagreed); no change within 72 hours shows as "no change by a person".
- Frozen exam (`ai_eval_set`): held-back human examples, never given to the AI as
  examples. A new rule or instruction version must pass it.
- Versioned AI instructions per rule (`ai_prompt_versions`, one active per rule).
- Notifications > **AI training** (Admin only): counts, most common decisions,
  shadow scorecard, **Add past status history**, **Freeze exam examples**, and
  Recording on/off with a reason (audited in activity logs).
- Donut: no counterpart. Donut never changes a lead's status or tag; the database
  trigger records changes from every client anyway.

## Not built yet (later, separately approved)
1. Shadow worker (Edge Function + cron) that writes predictions through the
   service-role `record_ai_shadow_prediction`. Needs approval for AI cost
   (estimate 300–600 checks a day with a daily limit).
2. Similar past decisions as examples in the AI prompt.
3. Optional fine-tuning: sends customer chats to the AI provider; needs separate
   approval, with names and phones removed first.

## Rules
- A rule may be proposed for Trial only after **30 agreements and 0 disagreements**
  in shadow mode and a passed exam. Trial → On only with the owner's approval.
- Never by AI: Paid, Partial paid, Scammed, Cancelled. Approvals stay with people.
  The agreed schedule is never changed.

## Timeline
| Weeks | Step |
| --- | --- |
| 1 | Apply migration, Add past status history, recording starts (tags too) |
| 2–6 | Training month: shadow predictions, weekly review of disagreements |
| 6–8 | Rules that pass go to Trial, one at a time |

## Tests
- `node scripts/test-job-start-db.mjs <PGlite dir>` runs
  `supabase/tests/168_ai_decision_training.sql` (24 checks, isolated).
- `src/lib/ai-training.test.ts`, `src/components/notifications/AiTrainingPanel.test.tsx`.

## Rollback
Quick stop: Recording off in the panel. Full removal: see the migration footer
(dropping the tables deletes the collected examples). No lead data is changed.

## AI Job in Progress has its own check log (2026-12-11)
The AI Job in Progress check is judged by `job_start_check_log` (migration
`20261231002800`), not by `ai_shadow_predictions`: it must also score "nothing yet"
results (to count missed jobs), keep the claims the rules refused, and work while
recording is off. Both judge the same way: the next status change by a person.
