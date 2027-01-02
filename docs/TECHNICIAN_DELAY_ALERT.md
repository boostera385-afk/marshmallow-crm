# Technician Delay Alert (2027-01-02)

A customer texts that they are still waiting. AI reads it at once, the job's **Technician Delay Alert** turns on, and the assigned technician is texted through Quo. Target: 60 seconds from the customer's text to Quo accepting ours.

## Flow
1. Quo webhook saves the text -> `lead_contact_events` trigger `technician_delay_enqueue` queues the job and calls the Edge Function `technician-delay-alert` when the transaction commits. A 20-second sweep (`technician-delay-alert` cron) covers anything missed.
2. AI (gpt-4o-mini, usage logged as `technician_delay`) answers late / no_show / no_contact / none / unclear with the customer's words. Phones, addresses and names are not in the request fields; the chat text is sent as written.
3. `finish_technician_delay_check` decides. AI never picks the recipient or writes the message.
4. `claim_technician_delay_sends` reads the job again, then the function posts to Quo. Delivery comes back through the existing webhook (`technician_delay_delivery` trigger).

## Rules
- Jobs: Scheduled, Tech Conversate Cx or Job in Progress, on the appointment day or the day after, in the customer's local time (state field, else the state in the address, else New York).
- One open alert per job. The same complaint again is counted, not texted.
- A new text needs 60 minutes since the last one and no technician reply; at most 3 per job in 24 hours and 50 in total.
- The office (Admin and Processors) is told instead when: the text came before the appointment time (except "nobody contacted me"), the customer has two jobs, the technician already replied, a limit was reached, the text failed or could not be confirmed, or AI did not answer in 60 seconds.
- Quo documents no duplicate protection: an unclear answer is never sent again. The delivery report settles it.
- The alert closes when the job's status, technician or date changes, or staff resolve it. Lead data is never changed.

## Access
Admin and Processor: everything on leads they can see. CS Admin: on/off sign. CS, Operators: nothing. Mode: Admin.

## Roll out (each step needs approval)
1. `supabase migration list`, then apply `supabase/migrations/20261231004500_technician_delay_alert.sql`. Mode starts as **Trial**.
2. Deploy `technician-delay-alert`. Secrets used, already set: `OPENAI_API_KEY`, `QUO_API_KEY`, and the shared cron secret.
3. Merge (Vercel publishes the CRM). Regenerate `src/integrations/supabase/types.ts`, then remove the `as never` casts in `src/hooks/useTechnicianDelay.ts`.
4. Review Trial in Settings > Feature Access. Send one real test on a test job whose technician phone is yours, then switch **On**.

Before the migration is applied the button stays hidden and the setting says it is unavailable.

## Verify
- `node scripts/test-technician-delay-db.mjs <PGlite dir>`: 68 checks, migration applied twice, disposable database only.
- Not verified locally: real AI judgement, the real Quo send, carrier delivery, the deployed timer and RLS, and the 60-second target.

## Efficiency
AI runs only for texts on today's active jobs (at most about 27 a day, read-only check 2027-01-02). A list of cards makes one request; all cards share one live subscription. The sweep reads small partial indexes and calls the function only when something waits. No production before/after was measured.

## Stop / roll back
Set the mode to **Off** (stops checks and queued texts at once). Full rollback is at the end of the migration.
