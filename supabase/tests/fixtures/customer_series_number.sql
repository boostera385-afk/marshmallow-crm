-- Disposable Postgres ONLY, after atomic_payment_workflow.sql. Never run against Supabase.
ALTER TABLE public.leads ADD COLUMN tech_name text, ADD COLUMN tech_number text, ADD COLUMN customer_phone text,
  ADD COLUMN customer_landline text, ADD COLUMN scheduled_time_end time DEFAULT '12:00',
  ADD COLUMN created_at timestamptz DEFAULT '2026-12-01T00:00:00Z';
CREATE FUNCTION marshmallow_private.schedule_phone_key(p text) RETURNS text LANGUAGE sql IMMUTABLE SET search_path='' AS $$
  SELECT CASE WHEN length(d)>=10 THEN right(d,10) END FROM (SELECT regexp_replace(coalesce(p,''),'[^0-9]','','g') AS d) x;
$$;
GRANT EXECUTE ON FUNCTION marshmallow_private.schedule_phone_key(text) TO authenticated;
CREATE TABLE public.quo_conversations(id uuid PRIMARY KEY, customer_number text);
CREATE TABLE public.quo_messages(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), conversation_id uuid, direction text, text text, created_at timestamptz);
UPDATE public.leads SET tech_number='(555) 010-0001', tech_name='Synthetic Tech A', customer_phone='(555) 020-00'||lpad(split_part(job_id,'-',2),2,'0');
UPDATE public.leads SET tech_number='+15550100002', tech_name='Synthetic Tech B' WHERE job_id IN ('TEST-10','TEST-11');
UPDATE public.leads SET tech_number=NULL WHERE job_id='TEST-12';
UPDATE public.leads SET tech_number='5550100003' WHERE job_id='TEST-13';
INSERT INTO public.quo_conversations VALUES
  ('18000000-0000-4000-a000-000000000001','+15550100001'),('18000000-0000-4000-a000-000000000003','+15550100003');
INSERT INTO public.quo_messages(conversation_id,direction,text,created_at) VALUES
  -- An old typo, then the real series; a later resend of #3 must not restart the count.
  ('18000000-0000-4000-a000-000000000001','outbound','*Customer #900*','2026-11-01'),
  ('18000000-0000-4000-a000-000000000001','outbound','*Customer # 3*','2026-12-02'),
  ('18000000-0000-4000-a000-000000000001','outbound',E'*Customer #4*\nCustomer Number: +1 555-020-0002','2026-12-03'),
  ('18000000-0000-4000-a000-000000000001','outbound','*Customer # 3*','2026-12-04'),
  ('18000000-0000-4000-a000-000000000001','inbound','*Customer # 77*','2026-12-05');
