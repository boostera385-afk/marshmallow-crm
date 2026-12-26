-- Read-only production check after 20261231003200_payment_method.sql. No customer data, no writes.
SELECT name, CASE WHEN ok THEN 'PASS' ELSE 'FAIL' END AS result FROM (VALUES
  ('leads.payment_method exists', EXISTS(SELECT 1 FROM information_schema.columns
    WHERE table_schema='public' AND table_name='leads' AND column_name='payment_method')),
  ('lead_payment_requests.payment_method exists', EXISTS(SELECT 1 FROM information_schema.columns
    WHERE table_schema='public' AND table_name='lead_payment_requests' AND column_name='payment_method')),
  ('both method checks validated', (SELECT count(*)=2 FROM pg_constraint
    WHERE conname IN ('leads_payment_method_check','lead_payment_requests_payment_method_check') AND convalidated)),
  ('workflow stores the method', pg_get_functiondef('marshmallow_private.payment_workflow(jsonb)'::regprocedure) LIKE '%payment_method=method%'),
  ('conflicts stay non-retryable', pg_get_functiondef('marshmallow_private.payment_workflow(jsonb)'::regprocedure) NOT LIKE '%40001%'),
  ('browser edit guard covers the method', pg_get_functiondef('marshmallow_private.payment_rpc_guard()'::regprocedure) LIKE '%payment_method%'),
  ('anon cannot execute the workflow', NOT has_function_privilege('anon','marshmallow_private.payment_workflow(jsonb)','EXECUTE'))
) c(name,ok);
