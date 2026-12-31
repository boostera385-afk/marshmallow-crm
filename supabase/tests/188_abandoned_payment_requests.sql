-- Disposable fixture only. Synthetic writes, NEVER run on shared production.
BEGIN;
CREATE TEMP TABLE checks(name text,result text);
GRANT SELECT,INSERT ON checks TO authenticated;
CREATE FUNCTION pg_temp.lead_id(n integer) RETURNS uuid LANGUAGE sql AS $$
  SELECT ('18000000-0000-4000-9000-'||lpad(n::text,12,'0'))::uuid $$;
CREATE FUNCTION pg_temp.act_as(n integer) RETURNS void LANGUAGE sql AS $$
  SELECT set_config('request.jwt.claim.sub','18000000-0000-4000-8000-'||lpad(n::text,12,'0'),true) $$;
CREATE FUNCTION pg_temp.pay(action text, lead_number integer, op integer, extras jsonb DEFAULT '{}') RETURNS jsonb
LANGUAGE sql AS $$
  SELECT public.workflow_requests(jsonb_build_object('kind','payment','action',action,'leadId',pg_temp.lead_id(lead_number),
    'operationId','18800000-0000-4000-a000-'||lpad(op::text,12,'0'),
    'expectedStatus','job_done','requestType','paid','amount',50,'paymentMethod','zelle')||extras) $$;
CREATE FUNCTION pg_temp.ok(name text, passed boolean) RETURNS void LANGUAGE sql AS $$
  INSERT INTO checks VALUES(name,CASE WHEN passed THEN 'PASS' ELSE 'FAIL' END) $$;

DO $$
DECLARE r jsonb; again jsonb; denied boolean; logs integer;
BEGIN
  -- The reported path: Processor requests Paid by mistake, then moves the lead on.
  PERFORM pg_temp.act_as(2);
  r:=pg_temp.pay('create',1,1);
  SET LOCAL ROLE authenticated;
  UPDATE public.leads SET status='job_in_progress' WHERE id=pg_temp.lead_id(1);
  RESET ROLE;
  PERFORM pg_temp.ok('moving the lead on closes its request and keeps the chosen status',
    (SELECT status='rejected' AND reviewed_by='18000000-0000-4000-8000-000000000002' AND reviewed_by_name='processor'
       AND reviewed_at IS NOT NULL AND review_note LIKE 'Closed automatically%' FROM public.lead_payment_requests WHERE id=(r->>'id')::uuid)
    AND (SELECT status='job_in_progress' AND payment_amount IS NULL FROM public.leads WHERE id=pg_temp.lead_id(1)));
  PERFORM pg_temp.ok('automatic close is audited exactly once with amount and method',
    (SELECT count(*)=1 FROM public.activity_logs WHERE action='payment_request_closed'
      AND details::jsonb->>'amount'='50' AND details::jsonb->>'payment_method'='zelle'
      AND details::jsonb->>'status_to'='job_in_progress'));
  r:=pg_temp.pay('create',1,2,'{"expectedStatus":"job_in_progress"}');
  PERFORM pg_temp.ok('Processor can request Paid again afterwards',
    (SELECT status='payment_requested' FROM public.leads WHERE id=pg_temp.lead_id(1))
    AND (SELECT count(*)=1 FROM public.lead_payment_requests WHERE lead_id=pg_temp.lead_id(1) AND status='pending'));
  UPDATE public.leads SET customer_schedule_requirements='Edited' WHERE id=pg_temp.lead_id(1);
  PERFORM pg_temp.ok('editing a lead without changing status keeps its request pending',
    (SELECT status='pending' FROM public.lead_payment_requests WHERE id=(r->>'id')::uuid));

  -- Normal reviews must not be mistaken for an abandoned request.
  PERFORM pg_temp.act_as(1);
  PERFORM pg_temp.pay('review',1,3,jsonb_build_object('requestId',r->>'id','decision','approved'));
  PERFORM pg_temp.ok('approval still records Paid with the saved amount',
    (SELECT status='paid' AND payment_amount=50 AND payment_method='zelle' FROM public.leads WHERE id=pg_temp.lead_id(1))
    AND (SELECT status='approved' AND reviewed_by_name='admin' FROM public.lead_payment_requests WHERE id=(r->>'id')::uuid));
  PERFORM pg_temp.act_as(2);
  r:=pg_temp.pay('create',2,4);
  PERFORM pg_temp.act_as(1);
  PERFORM pg_temp.pay('review',2,5,jsonb_build_object('requestId',r->>'id','decision','rejected','comment','No receipt'));
  PERFORM pg_temp.ok('normal decline still restores the previous status and keeps the Admin note',
    (SELECT status='job_done' FROM public.leads WHERE id=pg_temp.lead_id(2))
    AND (SELECT status='rejected' AND review_note='No receipt' FROM public.lead_payment_requests WHERE id=(r->>'id')::uuid));
  PERFORM pg_temp.ok('normal reviews add no automatic-close audit',
    (SELECT count(*)=1 FROM public.activity_logs WHERE action='payment_request_closed'));

  -- A request left over from before this migration.
  INSERT INTO public.lead_payment_requests(id,lead_id,previous_status,requested_by,requested_by_role,amount)
  VALUES('18800000-0000-4000-b000-000000000001',pg_temp.lead_id(3),'scheduled','18000000-0000-4000-8000-000000000002','processor',50);
  denied:=false;
  BEGIN PERFORM pg_temp.pay('review',3,6,'{"requestId":"18800000-0000-4000-b000-000000000001","decision":"approved"}');
  EXCEPTION WHEN SQLSTATE 'PT409' THEN denied:=true; END;
  PERFORM pg_temp.ok('approving a leftover request is refused and changes nothing',
    denied AND (SELECT status='job_done' AND payment_amount IS NULL FROM public.leads WHERE id=pg_temp.lead_id(3))
    AND (SELECT status='pending' FROM public.lead_payment_requests WHERE lead_id=pg_temp.lead_id(3)));
  PERFORM pg_temp.act_as(2);
  denied:=false;
  BEGIN PERFORM pg_temp.pay('review',3,7,'{"requestId":"18800000-0000-4000-b000-000000000001","decision":"rejected"}');
  EXCEPTION WHEN insufficient_privilege THEN denied:=true; END;
  PERFORM pg_temp.ok('Processor still cannot decline a request through review',denied);
  PERFORM pg_temp.act_as(1);
  r:=pg_temp.pay('review',3,8,'{"requestId":"18800000-0000-4000-b000-000000000001","decision":"rejected"}');
  SELECT count(*) INTO logs FROM public.activity_logs;
  again:=pg_temp.pay('review',3,8,'{"requestId":"18800000-0000-4000-b000-000000000001","decision":"rejected"}');
  PERFORM pg_temp.ok('Admin declines a leftover request; lead keeps its status; retry is idempotent',
    r=again AND r->>'status'='job_done' AND logs=(SELECT count(*) FROM public.activity_logs)
    AND (SELECT status='job_done' AND last_edited_by IS NULL FROM public.leads WHERE id=pg_temp.lead_id(3))
    AND (SELECT status='rejected' FROM public.lead_payment_requests WHERE lead_id=pg_temp.lead_id(3)));

  -- Server-side caller, and all-or-nothing on audit failure.
  PERFORM pg_temp.act_as(2);
  r:=pg_temp.pay('create',4,9);
  PERFORM set_config('test.fail_payment_audit','yes',true);
  denied:=false;
  BEGIN UPDATE public.leads SET status='scheduled' WHERE id=pg_temp.lead_id(4);
  EXCEPTION WHEN raise_exception THEN denied:=true; END;
  PERFORM set_config('test.fail_payment_audit','no',true);
  PERFORM pg_temp.ok('failed audit rolls back both the status change and the close',
    denied AND (SELECT status='payment_requested' FROM public.leads WHERE id=pg_temp.lead_id(4))
    AND (SELECT status='pending' FROM public.lead_payment_requests WHERE id=(r->>'id')::uuid));
  PERFORM set_config('request.jwt.claim.sub','',true);
  UPDATE public.leads SET status='scheduled' WHERE id=pg_temp.lead_id(4);
  PERFORM pg_temp.ok('server-side status change closes the request as System',
    (SELECT status='rejected' AND reviewed_by IS NULL AND reviewed_by_name='System' FROM public.lead_payment_requests WHERE id=(r->>'id')::uuid));
END $$;
SELECT * FROM checks ORDER BY name;
ROLLBACK;
