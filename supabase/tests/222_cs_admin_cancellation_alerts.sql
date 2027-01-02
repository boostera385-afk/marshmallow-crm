-- Disposable fixture only (notifications.sql). Synthetic writes, NEVER run on shared production.
BEGIN;
CREATE TEMP TABLE checks(name text,result text);
CREATE FUNCTION pg_temp.ok(name text, passed boolean) RETURNS void LANGUAGE sql AS $$
  INSERT INTO checks VALUES(name,CASE WHEN coalesce(passed,false) THEN 'PASS' ELSE 'FAIL' END) $$;
-- 1 admin, 2 processor, 3 CS owner, 4 other CS, 5 CS Admin, 6 operator, 7 second admin
CREATE FUNCTION pg_temp.ask(n integer, asker integer, by_role text) RETURNS text LANGUAGE plpgsql AS $$
DECLARE lead uuid := ('22200000-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid;
BEGIN
  INSERT INTO public.leads(id,job_id,customer_name,status) VALUES(lead,'ALERT-'||n,'Synthetic','cancellation_requested');
  INSERT INTO public.lead_cancellation_requests(lead_id,requested_by,requested_by_role,status)
    VALUES(lead,('15300000-0000-4000-8000-'||lpad(asker::text,12,'0'))::uuid,by_role,'pending');
  RETURN (SELECT string_agg(right(user_id::text,1),',' ORDER BY user_id) FROM public.notifications WHERE lead_id=lead AND kind='cancellation_request');
END $$;
SELECT pg_temp.ok('CS request: Admins, Processor and CS Admin', pg_temp.ask(1,3,'customer_service')='1,2,5,7');
SELECT pg_temp.ok('CS Admin request: Admins and Processor', pg_temp.ask(2,5,'cs_admin')='1,2,7');
SELECT pg_temp.ok('Processor request: Admins only', pg_temp.ask(3,2,'processor')='1,7');
SELECT * FROM checks ORDER BY name;
ROLLBACK;
