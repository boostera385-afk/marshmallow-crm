-- Read-only production check after 20261231003800_close_abandoned_payment_requests.sql. No customer data, no writes.
SELECT name, CASE WHEN ok THEN 'PASS' ELSE 'FAIL' END AS result FROM (VALUES
  ('close trigger is installed and enabled', EXISTS(SELECT 1 FROM pg_trigger WHERE tgrelid='public.leads'::regclass
    AND tgname='leads_close_abandoned_payment_request' AND tgenabled='O')),
  ('workflow lets Admins decline leftovers only', pg_get_functiondef('marshmallow_private.payment_workflow(jsonb)'::regprocedure)
    LIKE '%IF decision=''approved'' AND l.status<>''payment_requested''%'),
  ('workflow still stores the method', pg_get_functiondef('marshmallow_private.payment_workflow(jsonb)'::regprocedure) LIKE '%payment_method=method%'),
  ('conflicts stay non-retryable', pg_get_functiondef('marshmallow_private.payment_workflow(jsonb)'::regprocedure) NOT LIKE '%40001%'),
  ('clients cannot execute the trigger function', NOT has_function_privilege('anon','marshmallow_private.close_abandoned_payment_request()','EXECUTE')
    AND NOT has_function_privilege('authenticated','marshmallow_private.close_abandoned_payment_request()','EXECUTE')),
  ('anon cannot execute the workflow', NOT has_function_privilege('anon','marshmallow_private.payment_workflow(jsonb)','EXECUTE')),
  ('no pending request is stranded', NOT EXISTS(SELECT 1 FROM public.lead_payment_requests r JOIN public.leads l ON l.id=r.lead_id
    WHERE r.status='pending' AND l.status<>'payment_requested'))
) c(name,ok);
