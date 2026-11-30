-- =============================================================================
-- MANUAL DATA REPAIR (not a migration): restore the real amount on Paid leads
-- that were recorded at $1 after their Processor's payment request was declined.
-- =============================================================================
-- STATUS: PLAN ONLY. Do not run section 2 without explicit, per-run approval.
-- Target: shared production project kxiqholnmhkwhdkhtopp (run as postgres in the
-- SQL editor / MCP; never from the browser).
--
-- DEFECT
--   An Admin picking Paid on a lead in Paid Approval Pending got an empty amount
--   box, and the server refused a direct payment while the request was pending.
--   Admins therefore declined the Processor's request (which held the real
--   amount) and re-recorded Paid by hand at $1. Fixed in the CRM by commit
--   95594fd (Admin Paid now approves the pending request with its amount).
--   Production (read-only, 2026-11-30): 476 Paid leads at $1; 194 of them were
--   recorded at $1 within 30 minutes of declining a request for the real amount
--   (2026-07-15 .. 2026-11-28, requested total $35,625).
--
-- SCOPE (exactly what section 2 changes)
--   Paid leads where ALL of these hold:
--     * leads.status = 'paid' AND amount = 1 AND payment_amount = 1 (still $1);
--     * an activity_logs 'payment_recorded' entry for the lead with amount 1;
--     * a lead_payment_requests row for the lead, status 'rejected', reviewed
--       0-30 minutes before that recording;  the most recent such request is used;
--     * that request is a 'paid' request (not 'partial_paid');
--     * the lead has no APPROVED payment request (an approved Partial Paid plus a
--       later Paid request leaves the true total ambiguous).
--   Only leads.amount and leads.payment_amount change, from 1 to the request amount.
--   Status, paid date, screenshots, request rows, notes and all other columns are
--   untouched. Leads with no request carrying a real amount (~282) are out of scope.
--
-- EXCLUDED FOR A PERSON TO DECIDE (4 leads, listed by the section 1 query)
--   LD-5QPFPY, LD-FE4LZH  - the declined request was Partial Paid, lead recorded Paid
--   LD-SS17D7             - approved Partial Paid $30, then a declined Paid $30
--   LD-XW8IPW             - approved Partial Paid $100, then a declined Paid $150
--
-- SIDE EFFECTS OF SECTION 2 (all expected)
--   * leads_set_updated_at bumps updated_at on each repaired lead (CRM delta sync
--     then shows the new amount without a reload).
--   * leads_google_sheets_outbox enqueues each repaired lead (~190 rows): the
--     Google Sheet's amount is corrected by the normal sheets worker.
--   * Realtime broadcasts one UPDATE per lead to open CRM tabs.
--   * enforce_paid_status_rules: status is unchanged, so "Paid is final" holds.
--   * payment_rpc_guard only blocks the authenticated/anon roles; postgres passes.
--   * One activity_logs row per lead, action 'payment_amount_repaired', audits it.
--   No notifications (leads_notify_change fires on status only).
--
-- ROLLBACK: section 4 restores amount/payment_amount from the backup table.
-- =============================================================================


-- -----------------------------------------------------------------------------
-- 1. PREVIEW (read-only). Review every row before approving section 2.
--    repair = 'auto' rows are what section 2 changes; 'REVIEW' rows are excluded.
-- -----------------------------------------------------------------------------
WITH cand AS (
  SELECT l.id AS lead_id, l.job_id, l.amount AS old_amount, l.payment_amount AS old_payment_amount,
         x.recorded_at, x.req_id, x.req_amount, x.req_type,
         EXISTS (SELECT 1 FROM public.lead_payment_requests ap WHERE ap.lead_id = l.id AND ap.status = 'approved') AS has_approved
  FROM public.leads l
  JOIN LATERAL (
    SELECT a.created_at AS recorded_at, r.id AS req_id, r.amount AS req_amount, r.request_type AS req_type
    FROM public.activity_logs a
    JOIN public.lead_payment_requests r
      ON r.lead_id = l.id AND r.status = 'rejected'
     AND r.reviewed_at BETWEEN a.created_at - interval '30 minutes' AND a.created_at
    WHERE a.action = 'payment_recorded' AND a.target_id = l.id::text
      AND (a.details::jsonb ->> 'amount')::numeric = 1
    ORDER BY a.created_at DESC, r.reviewed_at DESC
    LIMIT 1
  ) x ON true
  WHERE l.status = 'paid' AND l.amount = 1 AND l.payment_amount = 1
)
SELECT job_id, to_char(recorded_at, 'YYYY-MM-DD') AS paid_on, req_amount AS new_amount, req_type,
       CASE WHEN req_type <> 'paid' THEN 'REVIEW: partial request recorded as paid'
            WHEN has_approved THEN 'REVIEW: earlier approved payment request'
            ELSE 'auto' END AS repair
FROM cand
ORDER BY repair DESC, recorded_at;
-- Expected on 2026-11-30: 190 'auto' rows (total $35,146) and 4 'REVIEW' rows.


-- -----------------------------------------------------------------------------
-- 2. APPLY (WRITES PRODUCTION - needs explicit approval for this run).
--    Set the two expected numbers from the section 1 preview you approved; the
--    transaction aborts if the live data no longer matches them.
-- -----------------------------------------------------------------------------
BEGIN;

CREATE TABLE IF NOT EXISTS marshmallow_private.repair_20261130_paid_amounts (
  lead_id uuid PRIMARY KEY,
  job_id text,
  old_amount numeric,
  old_payment_amount numeric,
  new_amount numeric NOT NULL CHECK (new_amount > 0),
  source_request_id uuid NOT NULL,
  repaired_at timestamptz NOT NULL DEFAULT now()
);
REVOKE ALL ON marshmallow_private.repair_20261130_paid_amounts FROM PUBLIC, anon, authenticated;

INSERT INTO marshmallow_private.repair_20261130_paid_amounts
  (lead_id, job_id, old_amount, old_payment_amount, new_amount, source_request_id)
SELECT c.lead_id, c.job_id, c.old_amount, c.old_payment_amount, c.req_amount, c.req_id
FROM (
  SELECT l.id AS lead_id, l.job_id, l.amount AS old_amount, l.payment_amount AS old_payment_amount,
         x.req_id, x.req_amount, x.req_type,
         EXISTS (SELECT 1 FROM public.lead_payment_requests ap WHERE ap.lead_id = l.id AND ap.status = 'approved') AS has_approved
  FROM public.leads l
  JOIN LATERAL (
    SELECT r.id AS req_id, r.amount AS req_amount, r.request_type AS req_type
    FROM public.activity_logs a
    JOIN public.lead_payment_requests r
      ON r.lead_id = l.id AND r.status = 'rejected'
     AND r.reviewed_at BETWEEN a.created_at - interval '30 minutes' AND a.created_at
    WHERE a.action = 'payment_recorded' AND a.target_id = l.id::text
      AND (a.details::jsonb ->> 'amount')::numeric = 1
    ORDER BY a.created_at DESC, r.reviewed_at DESC
    LIMIT 1
  ) x ON true
  WHERE l.status = 'paid' AND l.amount = 1 AND l.payment_amount = 1
) c
WHERE c.req_type = 'paid' AND NOT c.has_approved
ON CONFLICT (lead_id) DO NOTHING;

DO $$
DECLARE
  expected_rows constant int := 190;        -- from the approved section 1 preview
  expected_total constant numeric := 35146; -- from the approved section 1 preview
  n int; total numeric;
BEGIN
  SELECT count(*), coalesce(sum(new_amount), 0) INTO n, total
  FROM marshmallow_private.repair_20261130_paid_amounts
  WHERE repaired_at >= now() - interval '5 minutes';
  IF n <> expected_rows OR total <> expected_total THEN
    RAISE EXCEPTION 'Repair set changed since review: % rows / $% (expected % / $%). Nothing applied.',
      n, total, expected_rows, expected_total;
  END IF;
END $$;

UPDATE public.leads l
   SET amount = b.new_amount, payment_amount = b.new_amount
  FROM marshmallow_private.repair_20261130_paid_amounts b
 WHERE l.id = b.lead_id
   AND l.status = 'paid' AND l.amount = 1 AND l.payment_amount = 1;

INSERT INTO public.activity_logs (user_id, user_name, action, target_type, target_id, details)
SELECT NULL, 'Data repair 2026-11-30', 'payment_amount_repaired', 'lead', b.lead_id::text,
       jsonb_build_object('job_id', b.job_id, 'target_name', b.job_id, 'amount_from', b.old_amount,
                          'amount_to', b.new_amount, 'source_request_id', b.source_request_id,
                          'reason', 'Paid recorded at $1 after declining a request for the real amount')::text
FROM marshmallow_private.repair_20261130_paid_amounts b;

COMMIT;


-- -----------------------------------------------------------------------------
-- 3. VERIFY (read-only). Expect repaired = 190, still_at_1 = 0, mismatched = 0.
-- -----------------------------------------------------------------------------
SELECT count(*) AS repaired,
       count(*) FILTER (WHERE l.amount = 1 OR l.payment_amount = 1) AS still_at_1,
       count(*) FILTER (WHERE l.amount <> b.new_amount OR l.payment_amount <> b.new_amount) AS mismatched,
       count(*) FILTER (WHERE l.status <> 'paid') AS status_changed,
       sum(l.amount) AS total_amount
FROM marshmallow_private.repair_20261130_paid_amounts b
JOIN public.leads l ON l.id = b.lead_id;


-- -----------------------------------------------------------------------------
-- 4. ROLLBACK (WRITES PRODUCTION - only if the repair must be undone).
--    Restores only leads whose amount is still exactly what the repair set.
-- -----------------------------------------------------------------------------
-- BEGIN;
-- UPDATE public.leads l
--    SET amount = b.old_amount, payment_amount = b.old_payment_amount
--   FROM marshmallow_private.repair_20261130_paid_amounts b
--  WHERE l.id = b.lead_id AND l.amount = b.new_amount AND l.payment_amount = b.new_amount;
-- INSERT INTO public.activity_logs (user_id, user_name, action, target_type, target_id, details)
-- SELECT NULL, 'Data repair 2026-11-30 rollback', 'payment_amount_repair_reverted', 'lead', b.lead_id::text,
--        jsonb_build_object('job_id', b.job_id, 'amount_from', b.new_amount, 'amount_to', b.old_amount)::text
-- FROM marshmallow_private.repair_20261130_paid_amounts b;
-- COMMIT;
