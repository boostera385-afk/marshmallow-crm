-- Disposable fixture only. Synthetic writes, NEVER run on shared production.
BEGIN;
CREATE TEMP TABLE checks(name text,result text);
CREATE FUNCTION pg_temp.lead_id(n integer) RETURNS uuid LANGUAGE sql AS $$
  SELECT ('18000000-0000-4000-9000-'||lpad(n::text,12,'0'))::uuid $$;
CREATE FUNCTION pg_temp.request_id(n integer) RETURNS uuid LANGUAGE sql AS $$
  SELECT ('19200000-0000-4000-b000-'||lpad(n::text,12,'0'))::uuid $$;
CREATE FUNCTION pg_temp.act_as(n integer) RETURNS void LANGUAGE sql AS $$
  SELECT set_config('request.jwt.claim.sub','18000000-0000-4000-8000-'||lpad(n::text,12,'0'),true) $$;
CREATE FUNCTION pg_temp.ok(name text, passed boolean) RETURNS void LANGUAGE sql AS $$
  INSERT INTO checks VALUES(name,CASE WHEN passed THEN 'PASS' ELSE 'FAIL' END) $$;
-- Same writes as createCancellationRequest: the request, then the lead.
CREATE FUNCTION pg_temp.ask(n integer, by_role text DEFAULT 'customer_service') RETURNS void LANGUAGE sql AS $$
  INSERT INTO public.lead_cancellation_requests(id,lead_id,previous_status,requested_by_role,comment,proof)
    SELECT pg_temp.request_id(n),id,status,by_role,'Found someone else','Chat' FROM public.leads WHERE id=pg_temp.lead_id(n);
  UPDATE public.leads SET status='cancellation_requested' WHERE id=pg_temp.lead_id(n) $$;
CREATE FUNCTION pg_temp.review(n integer, decision text) RETURNS jsonb LANGUAGE sql AS $$
  SELECT public.workflow_requests(jsonb_build_object('kind','cancellation','action','review','leadId',pg_temp.lead_id(n),
    'requestId',pg_temp.request_id(n),'decision',decision,'comment','Checked')) $$;
CREATE FUNCTION pg_temp.pay(action text, n integer, op integer, extras jsonb DEFAULT '{}') RETURNS jsonb LANGUAGE sql AS $$
  SELECT public.workflow_requests(jsonb_build_object('kind','payment','action',action,'leadId',pg_temp.lead_id(n),
    'operationId','19200000-0000-4000-a000-'||lpad(op::text,12,'0'),
    'expectedStatus','job_done','requestType','paid','amount',50,'paymentMethod','zelle')||extras) $$;
CREATE FUNCTION pg_temp.lead_status(n integer) RETURNS text LANGUAGE sql AS $$
  SELECT status FROM public.leads WHERE id=pg_temp.lead_id(n) $$;
CREATE FUNCTION pg_temp.request_status(n integer) RETURNS text LANGUAGE sql AS $$
  SELECT status FROM public.lead_cancellation_requests WHERE id=pg_temp.request_id(n) $$;
CREATE FUNCTION pg_temp.payment_status(n integer) RETURNS text LANGUAGE sql AS $$
  SELECT status FROM public.lead_payment_requests WHERE lead_id=pg_temp.lead_id(n) $$;

DO $$
DECLARE r jsonb; again jsonb; denied boolean; logs integer; role_number integer;
BEGIN
  -- Reported defect: cancellation requested from Paid Approval Pending, then rejected.
  PERFORM pg_temp.act_as(2);
  r:=pg_temp.pay('create',1,1);
  PERFORM pg_temp.ask(1);
  PERFORM pg_temp.ok('payment request stays pending during cancellation review',pg_temp.payment_status(1)='pending');
  PERFORM pg_temp.act_as(1);
  denied:=false;
  BEGIN PERFORM pg_temp.pay('review',1,2,jsonb_build_object('requestId',r->>'id','decision','approved'));
  EXCEPTION WHEN SQLSTATE 'PT409' THEN denied:=true; END;
  PERFORM pg_temp.ok('payment cannot be approved during cancellation review',denied);
  again:=pg_temp.review(1,'rejected');
  PERFORM pg_temp.ok('rejecting restores Paid Approval Pending with its payment request',
    again->>'status'='payment_requested' AND pg_temp.lead_status(1)='payment_requested'
    AND pg_temp.payment_status(1)='pending' AND pg_temp.request_status(1)='rejected');
  PERFORM pg_temp.pay('review',1,3,jsonb_build_object('requestId',r->>'id','decision','approved'));
  PERFORM pg_temp.ok('restored payment request can still be approved',pg_temp.lead_status(1)='paid' AND pg_temp.payment_status(1)='approved');

  PERFORM pg_temp.act_as(2);
  PERFORM pg_temp.pay('create',2,4);
  PERFORM pg_temp.ask(2);
  PERFORM pg_temp.act_as(1);
  PERFORM pg_temp.review(2,'approved');
  PERFORM pg_temp.ok('approving cancels the lead with its reason and closes the payment request',
    (SELECT status='cancelled' AND cancellation_reason=E'Comment: Found someone else\nProof: Chat' FROM public.leads WHERE id=pg_temp.lead_id(2))
    AND pg_temp.payment_status(2)='rejected' AND pg_temp.request_status(2)='approved');

  PERFORM pg_temp.act_as(2);
  r:=pg_temp.pay('create',3,5);
  PERFORM pg_temp.ask(3);
  PERFORM pg_temp.act_as(1);
  PERFORM pg_temp.pay('review',3,6,jsonb_build_object('requestId',r->>'id','decision','rejected'));
  PERFORM pg_temp.review(3,'rejected');
  PERFORM pg_temp.ok('payment declined meanwhile: rejecting returns to the status before the payment request',pg_temp.lead_status(3)='job_done');

  -- Partial Paid.
  PERFORM pg_temp.pay('direct',4,7,'{"requestType":"partial_paid"}');
  PERFORM pg_temp.ask(4);
  PERFORM pg_temp.act_as(2);
  denied:=false;
  BEGIN PERFORM pg_temp.review(4,'rejected'); EXCEPTION WHEN insufficient_privilege THEN denied:=true; END;
  PERFORM pg_temp.ok('Processor cannot restore Partial Paid, and nothing is saved',
    denied AND pg_temp.lead_status(4)='cancellation_requested' AND pg_temp.request_status(4)='pending');
  PERFORM pg_temp.act_as(1);
  PERFORM pg_temp.review(4,'rejected');
  PERFORM pg_temp.ok('Admin restores Partial Paid with its recorded payment',
    (SELECT status='partial_paid' AND payment_amount=50 FROM public.leads WHERE id=pg_temp.lead_id(4)));

  -- A browser-written previous_status cannot grant Paid or a phantom approval.
  PERFORM pg_temp.ask(5);
  UPDATE public.lead_cancellation_requests SET previous_status='paid' WHERE id=pg_temp.request_id(5);
  denied:=false;
  BEGIN PERFORM pg_temp.review(5,'rejected'); EXCEPTION WHEN insufficient_privilege THEN denied:=true; END;
  PERFORM pg_temp.ok('forged previous status cannot mark a lead paid',denied AND pg_temp.lead_status(5)='cancellation_requested');
  UPDATE public.lead_cancellation_requests SET previous_status='payment_requested' WHERE id=pg_temp.request_id(5);
  PERFORM pg_temp.review(5,'rejected');
  PERFORM pg_temp.ok('Paid Approval Pending without a payment request becomes Payment Pending',pg_temp.lead_status(5)='payment_pending');

  -- Ordinary reviews, roles and retries.
  PERFORM pg_temp.ask(6,'cs_admin');
  FOREACH role_number IN ARRAY ARRAY[3,4,5,6] LOOP
    PERFORM pg_temp.act_as(role_number);
    denied:=false;
    BEGIN PERFORM pg_temp.review(6,'approved'); EXCEPTION WHEN insufficient_privilege THEN denied:=true; END;
    PERFORM pg_temp.ok('role '||(SELECT role FROM public.user_roles WHERE user_id=auth.uid())||' cannot review',
      denied AND pg_temp.request_status(6)='pending');
  END LOOP;
  PERFORM set_config('request.jwt.claim.sub','',true);
  denied:=false;
  BEGIN PERFORM pg_temp.review(6,'approved'); EXCEPTION WHEN insufficient_privilege THEN denied:=true; END;
  PERFORM pg_temp.ok('unauthenticated caller cannot review',denied);
  PERFORM pg_temp.act_as(2);
  PERFORM set_config('test.fail_payment_write','yes',true);
  denied:=false;
  BEGIN PERFORM pg_temp.review(6,'approved'); EXCEPTION WHEN raise_exception THEN denied:=true; END;
  PERFORM set_config('test.fail_payment_write','no',true);
  PERFORM pg_temp.ok('failed lead write leaves the request pending, never stranded',denied AND pg_temp.request_status(6)='pending');
  PERFORM set_config('test.fail_payment_audit','yes',true);
  denied:=false;
  BEGIN PERFORM pg_temp.review(6,'approved'); EXCEPTION WHEN raise_exception THEN denied:=true; END;
  PERFORM set_config('test.fail_payment_audit','no',true);
  PERFORM pg_temp.ok('failed audit rolls back the review',
    denied AND pg_temp.request_status(6)='pending' AND pg_temp.lead_status(6)='cancellation_requested');
  r:=pg_temp.review(6,'rejected');
  SELECT count(*) INTO logs FROM public.activity_logs;
  again:=pg_temp.review(6,'rejected');
  PERFORM pg_temp.ok('Processor rejects a CS Admin request; retry returns the saved outcome with no second audit',
    r=again AND pg_temp.lead_status(6)='job_done' AND logs=(SELECT count(*) FROM public.activity_logs)
    AND (SELECT count(*)=1 FROM public.activity_logs WHERE action='cancellation_rejected' AND target_id=pg_temp.lead_id(6)::text));
  denied:=false;
  BEGIN PERFORM pg_temp.review(6,'approved'); EXCEPTION WHEN SQLSTATE 'PT409' THEN denied:=true; END;
  PERFORM pg_temp.ok('a reviewed request cannot be reversed',denied AND pg_temp.lead_status(6)='job_done');
  PERFORM pg_temp.ask(7,'processor');
  denied:=false;
  BEGIN PERFORM pg_temp.review(7,'approved'); EXCEPTION WHEN insufficient_privilege THEN denied:=true; END;
  PERFORM pg_temp.ok('Processor cannot review a Processor request',denied AND pg_temp.request_status(7)='pending');
  UPDATE public.leads SET status='scheduled' WHERE id=pg_temp.lead_id(7);
  PERFORM pg_temp.act_as(1);
  PERFORM pg_temp.review(7,'rejected');
  PERFORM pg_temp.ok('rejecting after the lead moved on keeps its current status and schedule',
    (SELECT status='scheduled' AND scheduled_date='2026-11-25' AND scheduled_time_start='10:00' FROM public.leads WHERE id=pg_temp.lead_id(7)));
END $$;
SELECT * FROM checks ORDER BY name;
ROLLBACK;
