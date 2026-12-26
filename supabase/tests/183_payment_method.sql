-- Disposable fixture only (scripts/test-atomic-payments-db.mjs). NEVER run on shared production.
BEGIN;
CREATE TEMP TABLE method_checks(name text,result text);
CREATE FUNCTION pg_temp.pay(action text, lead_number integer, operation_number integer,
  extras jsonb DEFAULT '{}'::jsonb) RETURNS jsonb LANGUAGE sql AS $$
  SELECT public.workflow_requests(jsonb_build_object(
    'kind','payment','action',action,
    'leadId','18000000-0000-4000-9000-'||lpad(lead_number::text,12,'0'),
    'operationId','18000000-0000-4000-b000-'||lpad(operation_number::text,12,'0'),
    'expectedStatus','job_done','requestType','paid','amount',350)||extras);
$$;
CREATE FUNCTION pg_temp.act_as(n integer) RETURNS void LANGUAGE sql AS $$
  SELECT set_config('request.jwt.claim.sub','18000000-0000-4000-8000-'||lpad(n::text,12,'0'),true);
$$;
DO $$
DECLARE r jsonb; again jsonb; denied boolean; m text; n integer:=0;
BEGIN
  PERFORM pg_temp.act_as(1);
  FOREACH m IN ARRAY ARRAY['zelle','venmo','cash_app','other'] LOOP
    n:=n+1;
    PERFORM pg_temp.pay('direct',n,n,jsonb_build_object('paymentMethod',m));
    INSERT INTO method_checks VALUES('direct payment saves amount, method and audit: '||m,
      CASE WHEN (SELECT status='paid' AND payment_amount=350 AND payment_method=m FROM public.leads WHERE job_id='TEST-'||n)
        AND (SELECT details::jsonb->>'payment_method'=m FROM public.activity_logs WHERE action='payment_recorded'
             AND details::jsonb->>'job_id'='TEST-'||n) THEN 'PASS' ELSE 'FAIL' END);
  END LOOP;
  FOREACH m IN ARRAY ARRAY['cash','ZELLE','paypal'] LOOP
    denied:=false; n:=n+1;
    BEGIN PERFORM pg_temp.pay('direct',5,n,jsonb_build_object('paymentMethod',m));
    EXCEPTION WHEN invalid_parameter_value THEN denied:=true; END;
    INSERT INTO method_checks VALUES('unknown method rejected without a payment: '||m,
      CASE WHEN denied AND (SELECT status='job_done' FROM public.leads WHERE job_id='TEST-5') THEN 'PASS' ELSE 'FAIL' END);
  END LOOP;

  -- Processor request carries the method; approval keeps it even if the browser sends another.
  PERFORM pg_temp.act_as(2);
  r:=pg_temp.pay('create',6,20,jsonb_build_object('paymentMethod','venmo'));
  again:=pg_temp.pay('create',6,20,jsonb_build_object('paymentMethod','venmo'));
  INSERT INTO method_checks VALUES('request stores method; lead has none until approval; retry is idempotent',
    CASE WHEN r=again AND (SELECT payment_method='venmo' FROM public.lead_payment_requests WHERE id=(r->>'id')::uuid)
      AND (SELECT payment_method IS NULL FROM public.leads WHERE job_id='TEST-6') THEN 'PASS' ELSE 'FAIL' END);
  PERFORM pg_temp.act_as(1);
  PERFORM pg_temp.pay('review',6,21,jsonb_build_object('requestId',r->>'id','decision','approved','paymentMethod','zelle'));
  INSERT INTO method_checks VALUES('approval keeps the requester method, not the browser value',
    CASE WHEN (SELECT status='paid' AND payment_method='venmo' FROM public.leads WHERE job_id='TEST-6')
      AND (SELECT payment_method='venmo' FROM public.lead_payment_requests WHERE id=(r->>'id')::uuid) THEN 'PASS' ELSE 'FAIL' END);

  -- Older tab / older request without a method.
  PERFORM pg_temp.act_as(2);
  r:=pg_temp.pay('create',7,22);
  PERFORM pg_temp.act_as(1);
  PERFORM pg_temp.pay('review',7,23,jsonb_build_object('requestId',r->>'id','decision','approved','paymentMethod','cash_app'));
  INSERT INTO method_checks VALUES('Admin completes a request that had no method, on request and lead',
    CASE WHEN (SELECT payment_method='cash_app' FROM public.leads WHERE job_id='TEST-7')
      AND (SELECT payment_method='cash_app' FROM public.lead_payment_requests WHERE id=(r->>'id')::uuid) THEN 'PASS' ELSE 'FAIL' END);
  PERFORM pg_temp.act_as(2);
  r:=pg_temp.pay('create',8,24);
  PERFORM pg_temp.act_as(1);
  PERFORM pg_temp.pay('review',8,25,jsonb_build_object('requestId',r->>'id','decision','rejected','paymentMethod','zelle'));
  INSERT INTO method_checks VALUES('rejection records no method anywhere',
    CASE WHEN (SELECT status='job_done' AND payment_method IS NULL FROM public.leads WHERE job_id='TEST-8')
      AND (SELECT payment_method IS NULL FROM public.lead_payment_requests WHERE id=(r->>'id')::uuid) THEN 'PASS' ELSE 'FAIL' END);
  PERFORM pg_temp.pay('direct',9,26);
  INSERT INTO method_checks VALUES('older open tab can still save, as not recorded',
    CASE WHEN (SELECT status='paid' AND payment_method IS NULL FROM public.leads WHERE job_id='TEST-9') THEN 'PASS' ELSE 'FAIL' END);
  PERFORM pg_temp.pay('direct',10,27,jsonb_build_object('requestType','partial_paid','amount',100,'paymentMethod','zelle'));
  PERFORM pg_temp.pay('direct',10,28,jsonb_build_object('expectedStatus','partial_paid','amount',250,'paymentMethod','venmo'));
  INSERT INTO method_checks VALUES('final payment replaces the partial amount and method together',
    CASE WHEN (SELECT status='paid' AND payment_amount=250 AND payment_method='venmo' FROM public.leads WHERE job_id='TEST-10') THEN 'PASS' ELSE 'FAIL' END);

  FOR n IN 3..6 LOOP
    PERFORM pg_temp.act_as(n); denied:=false;
    BEGIN PERFORM pg_temp.pay('direct',11,30+n,jsonb_build_object('paymentMethod','zelle'));
    EXCEPTION WHEN insufficient_privilege THEN denied:=true; END;
    INSERT INTO method_checks VALUES('excluded role cannot record a method: '||n,CASE WHEN denied THEN 'PASS' ELSE 'FAIL' END);
  END LOOP;
  PERFORM pg_temp.act_as(1);
END $$;
GRANT SELECT,INSERT ON method_checks TO authenticated;
GRANT INSERT ON public.leads TO authenticated;
SET LOCAL ROLE authenticated;
DO $$
DECLARE denied boolean; job text;
BEGIN
  FOREACH job IN ARRAY ARRAY['TEST-1','TEST-11'] LOOP
    denied:=false;
    BEGIN UPDATE public.leads SET payment_method='other' WHERE job_id=job;
    EXCEPTION WHEN insufficient_privilege THEN denied:=true; END;
    INSERT INTO method_checks VALUES('direct browser method edit refused: '||job,CASE WHEN denied THEN 'PASS' ELSE 'FAIL' END);
  END LOOP;
  denied:=false;
  BEGIN INSERT INTO public.leads(id,job_id,status,payment_method) VALUES(gen_random_uuid(),'TEST-X','job_done','zelle');
  EXCEPTION WHEN insufficient_privilege THEN denied:=SQLERRM LIKE 'Use the payment%'; END;
  INSERT INTO method_checks VALUES('new lead cannot arrive with a method',CASE WHEN denied THEN 'PASS' ELSE 'FAIL' END);
  UPDATE public.leads SET customer_name='Synthetic edit' WHERE job_id='TEST-1';
  INSERT INTO method_checks SELECT 'ordinary edits to a Paid lead still work and keep the method',
    CASE WHEN customer_name='Synthetic edit' AND payment_method='zelle' THEN 'PASS' ELSE 'FAIL' END FROM public.leads WHERE job_id='TEST-1';
END $$;
RESET ROLE;
SELECT * FROM method_checks ORDER BY name;
ROLLBACK;
