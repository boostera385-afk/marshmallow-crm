-- Disposable Postgres ONLY, after fixtures/atomic_payment_workflow.sql. Never run this against Supabase.
ALTER TABLE public.leads ADD COLUMN cancellation_reason text;
ALTER TABLE public.lead_payment_requests ADD COLUMN created_at timestamptz NOT NULL DEFAULT clock_timestamp();
CREATE TABLE public.lead_cancellation_requests(
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),lead_id uuid REFERENCES public.leads(id),previous_status text NOT NULL,
  requested_by uuid,requested_by_role text NOT NULL,comment text NOT NULL,proof text,proof_image_path text,
  status text NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','approved','rejected')),
  reviewed_by uuid,reviewed_by_name text,reviewed_at timestamptz,review_note text
);
