-- Read-only production check after 20261231003900_atomic_cancellation_review.sql. No customer data, no writes.
SELECT name, CASE WHEN ok THEN 'PASS' ELSE 'FAIL' END AS result FROM (VALUES
  ('transport routes cancellation reviews', pg_get_functiondef('public.workflow_requests(jsonb)'::regprocedure) LIKE '%cancellation_review(p_input)%'),
  ('transport still routes payments', pg_get_functiondef('public.workflow_requests(jsonb)'::regprocedure) LIKE '%payment_workflow(p_input)%'),
  ('transport still runs as the caller', (SELECT NOT prosecdef FROM pg_proc WHERE oid='public.workflow_requests(jsonb)'::regprocedure)),
  ('conflicts are non-retryable', pg_get_functiondef('marshmallow_private.cancellation_review(jsonb)'::regprocedure) NOT LIKE '%40001%'),
  ('anon cannot review', NOT has_function_privilege('anon','marshmallow_private.cancellation_review(jsonb)','EXECUTE')
    AND NOT has_function_privilege('anon','public.workflow_requests(jsonb)','EXECUTE')),
  ('close trigger waits for cancellation review', EXISTS(SELECT 1 FROM pg_trigger WHERE tgrelid='public.leads'::regclass
    AND tgname='leads_close_abandoned_payment_request' AND tgenabled='O' AND pg_get_triggerdef(oid) LIKE '%cancellation_requested%')),
  ('no pending payment request is stranded', NOT EXISTS(SELECT 1 FROM public.lead_payment_requests r JOIN public.leads l ON l.id=r.lead_id
    WHERE r.status='pending' AND l.status NOT IN ('payment_requested','cancellation_requested')))
) c(name,ok);
