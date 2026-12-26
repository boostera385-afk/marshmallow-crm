-- Read-only production check after 20261231003300_customer_series_number.sql. No customer data, no writes.
SELECT name, CASE WHEN ok THEN 'PASS' ELSE 'FAIL' END AS result FROM (VALUES
  ('both leads columns exist', (SELECT count(*)=2 FROM information_schema.columns
    WHERE table_schema='public' AND table_name='leads' AND column_name IN ('tech_series_number','tech_message_schedule'))),
  ('number range check validated', EXISTS(SELECT 1 FROM pg_constraint WHERE conname='leads_tech_series_number_check' AND convalidated)),
  ('three triggers enabled', (SELECT count(*)=3 FROM pg_trigger
    WHERE tgrelid='public.leads'::regclass AND tgname LIKE 'leads\_tech\_series\_%' AND tgenabled='O')),
  ('signed-in users can call both functions', has_function_privilege('authenticated','public.save_tech_series(uuid,integer,text,date,time,time)','EXECUTE')
    AND has_function_privilege('authenticated','public.suggest_tech_series(uuid)','EXECUTE')),
  ('anon cannot call either function', NOT has_function_privilege('anon','public.save_tech_series(uuid,integer,text,date,time,time)','EXECUTE')
    AND NOT has_function_privilege('anon','public.suggest_tech_series(uuid)','EXECUTE')),
  ('server checks the role itself', pg_get_functiondef('marshmallow_private.save_tech_series(uuid,integer,text,date,time,time)'::regprocedure) LIKE '%has_role(caller%'),
  ('Operator lead read does not return the number', pg_get_functiondef('public.get_operator_safe_leads()'::regprocedure) NOT LIKE '%tech_series%')
) c(name,ok);
