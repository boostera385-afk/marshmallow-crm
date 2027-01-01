-- Read-only production check after 20261231004400_cs_admin_cancellations_and_coverage.sql. No customer data, no writes.
SELECT name, CASE WHEN ok THEN 'PASS' ELSE 'FAIL' END AS result FROM (VALUES
  ('CS Admin reviews Customer Service requests, never their own', pg_get_functiondef('marshmallow_private.cancellation_review(jsonb)'::regprocedure)
    LIKE '%cs_admin AND r.requested_by_role=''customer_service'' AND r.requested_by IS DISTINCT FROM caller%'),
  ('CS Admin is alerted for Customer Service requests', pg_get_functiondef('marshmallow_private.notify_request_created()'::regprocedure)
    LIKE '%WHEN ''customer_service'' THEN ARRAY[''admin'', ''processor'', ''cs_admin'']%'),
  ('Copilot includes Cancellation Requests for CS Admin', pg_get_functiondef('public.copilot_nav_allowed(text)'::regprocedure)
    LIKE '%p_section=''cancellation_requests'' AND r IN (''processor'',''cs_admin'')%'),
  ('coverage report checks the caller with a fixed search path', (SELECT prosecdef AND provolatile='s' AND proconfig=ARRAY['search_path=""']
    AND prosrc LIKE '%42501%' FROM pg_proc WHERE oid='public.get_lead_coverage_report(timestamptz,timestamptz)'::regprocedure)),
  ('signed-in users can call the coverage report', has_function_privilege('authenticated','public.get_lead_coverage_report(timestamptz,timestamptz)','EXECUTE')),
  ('anon can call none of them', NOT has_function_privilege('anon','public.get_lead_coverage_report(timestamptz,timestamptz)','EXECUTE')
    AND NOT has_function_privilege('anon','marshmallow_private.cancellation_review(jsonb)','EXECUTE')
    AND NOT has_function_privilege('anon','public.copilot_nav_allowed(text)','EXECUTE'))
) c(name,ok);
