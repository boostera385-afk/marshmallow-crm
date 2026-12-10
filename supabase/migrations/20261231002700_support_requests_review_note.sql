-- =============================================================================
-- Migration : 20261231002700_support_requests_review_note.sql
-- Purpose   : Admin's comment on a request (Issues & Requests).
--
-- WHY (manager request, 2026-12-10)
--   When Admin approves, starts, closes or rejects a request, the sender should
--   see why. A comment is optional for every status except Rejected, where the
--   Edge Function `support-requests` requires a reason.
--
-- WHAT
--   public.support_requests.review_note: the comment given with the latest
--   status change (<= 1000 characters). Written only by the Edge Function
--   (service role); readable through the existing SELECT policy (the sender
--   sees the comment on their own request, Admin sees all).
--
-- NOT CHANGED : policies, grants, the clean-up job, other tables. Idempotent.
--
-- APPLY : supabase db push, BEFORE deploying the updated `support-requests`.
--
-- ROLLBACK : ALTER TABLE public.support_requests DROP COLUMN IF EXISTS review_note;
--            (deploy the previous `support-requests` first: it does not write it).
-- =============================================================================

BEGIN;

ALTER TABLE public.support_requests
  ADD COLUMN IF NOT EXISTS review_note text;

ALTER TABLE public.support_requests
  DROP CONSTRAINT IF EXISTS support_requests_review_note_length;
ALTER TABLE public.support_requests
  ADD CONSTRAINT support_requests_review_note_length
  CHECK (review_note IS NULL OR char_length(review_note) <= 1000);

COMMIT;
