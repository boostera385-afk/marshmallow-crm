-- WRITE-BASED, ISOLATED ONLY. Never run against the shared production project.
-- Covers 20261231002100_ai_status_explain.sql: job_start_monitor 'explain', the
-- read behind the AI tag's hover card.
--   * Admin and Processor get the AI's own log line for the lead's current status
--     (Job in Progress and Payment Pending) and the last check;
--   * a status set by a person, or only a correction line, is never shown as an
--     AI decision; plain-text log lines do not break the read;
--   * CS is refused; a lead outside the caller's status scope is refused; a bad
--     lead id is refused;
--   * explain writes nothing.
BEGIN;
CREATE TEMP TABLE checks(name text,result text);
GRANT ALL ON checks TO authenticated,service_role,anon;
CREATE FUNCTION pg_temp.check_result(label text,ok boolean) RETURNS void LANGUAGE sql AS $$
 INSERT INTO checks VALUES(label,CASE WHEN coalesce(ok,false) THEN 'PASS' ELSE 'FAIL' END);
$$;
CREATE FUNCTION pg_temp.check_error(label text,statement text,code text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN EXECUTE statement; PERFORM pg_temp.check_result(label,false);
EXCEPTION WHEN OTHERS THEN PERFORM pg_temp.check_result(label,sqlstate=code); END $$;
GRANT EXECUTE ON FUNCTION pg_temp.check_result(text,boolean) TO authenticated,service_role,anon;
GRANT EXECUTE ON FUNCTION pg_temp.check_error(text,text,text) TO authenticated,service_role,anon;

-- 1 admin, 2 processor, 3 CS, 4 processor who cannot see Payment Pending.
INSERT INTO auth.users(id,email) SELECT ('17000000-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid,'explain-'||n||'@example.invalid' FROM generate_series(1,4) n;
INSERT INTO public.profiles(id,full_name) SELECT id,'Synthetic '||right(id::text,1) FROM auth.users WHERE id::text LIKE '17000000-%';
INSERT INTO public.user_roles(user_id,role) VALUES
 ('17000000-0000-4000-8000-000000000001','admin'),('17000000-0000-4000-8000-000000000002','processor'),
 ('17000000-0000-4000-8000-000000000003','customer_service'),('17000000-0000-4000-8000-000000000004','processor');
INSERT INTO public.lead_status_visibility(user_id,role,status,is_visible) VALUES
 ('17000000-0000-4000-8000-000000000004','processor','payment_pending',false);

-- A: AI moved to Job in Progress. B: AI moved to Payment Pending. C: a person moved
-- it to Job in Progress (an older AI line exists). D: AI marker but only a
-- correction line (no set_by). All start Scheduled; the status trigger owns
-- status_source.
INSERT INTO public.leads(id,job_id,customer_name,customer_phone,status,created_at)
SELECT v.id::uuid,v.job,v.name,'(555) 070-000'||v.n,'scheduled',now()-interval '3 days'
FROM (VALUES ('17000000-0000-4000-8000-0000000000a1','EX-A','Ann Synthetic',1),('17000000-0000-4000-8000-0000000000b1','EX-B','Ben Synthetic',2),
             ('17000000-0000-4000-8000-0000000000c1','EX-C','Cat Synthetic',3),('17000000-0000-4000-8000-0000000000d1','EX-D','Dan Synthetic',4)) v(id,job,name,n);
SELECT set_config('marshmallow.status_source','ai',true);
UPDATE public.leads SET status='job_in_progress' WHERE job_id IN ('EX-A','EX-D');
UPDATE public.leads SET status='payment_pending' WHERE job_id='EX-B';
SELECT set_config('marshmallow.status_source','',true);
UPDATE public.leads SET status='job_in_progress' WHERE job_id='EX-C';

INSERT INTO public.activity_logs(user_id,user_name,action,target_type,target_id,details,created_at) VALUES
 (NULL,'AI Job in Progress','status_changed','lead','17000000-0000-4000-8000-0000000000a1',
  '{"set_by":"ai","status_from":"scheduled","status_to":"job_in_progress","message":"AI moved EX-A to Job in Progress. Customer said: \"Yes he came\". Agreed schedule unchanged."}',now()-interval '2 hours'),
 -- A newer plain-text line with an AI name must not break the read.
 (NULL,'AI Job in Progress','note','lead','17000000-0000-4000-8000-0000000000a1','plain text, not JSON',now()-interval '1 hour'),
 (NULL,'AI Job in Progress','status_changed','lead','17000000-0000-4000-8000-0000000000b1',
  '{"set_by":"ai","status_from":"scheduled","status_to":"job_in_progress","message":"older move"}',now()-interval '5 hours'),
 (NULL,'AI Payment Pending','status_changed','lead','17000000-0000-4000-8000-0000000000b1',
  '{"set_by":"ai","status_from":"job_in_progress","status_to":"payment_pending","message":"AI moved EX-B to Payment Pending. Technician said: \"Job done\". Agreed schedule unchanged."}',now()-interval '30 minutes'),
 (NULL,'AI Job in Progress','status_changed','lead','17000000-0000-4000-8000-0000000000c1',
  '{"set_by":"ai","status_from":"scheduled","status_to":"job_in_progress","message":"earlier AI move"}',now()-interval '1 day'),
 (NULL,'AI Job in Progress (correction)','status_changed','lead','17000000-0000-4000-8000-0000000000d1',
  '{"status_from":"scheduled","status_to":"job_in_progress","message":"correction"}',now()-interval '1 hour');
INSERT INTO marshmallow_private.job_start_queue(lead_id,state,checked_at,result) VALUES
 ('17000000-0000-4000-8000-0000000000a1','checked',now()-interval '10 minutes','{"decision":"not_yet","reason":"Tech has not said done"}');

CREATE TEMP TABLE before_counts AS SELECT (SELECT count(*) FROM public.activity_logs) logs,
  (SELECT md5(string_agg(id::text||status||coalesce(status_source,''),',' ORDER BY id)) FROM public.leads) leads,
  (SELECT md5(string_agg(lead_id::text||state||generation,',' ORDER BY lead_id)) FROM marshmallow_private.job_start_queue) queue;
GRANT SELECT ON before_counts TO authenticated;

SELECT set_config('request.jwt.claim.sub','17000000-0000-4000-8000-000000000002',true);
SET LOCAL ROLE authenticated;
CREATE TEMP TABLE got AS SELECT j.job, public.job_start_monitor(jsonb_build_object('action','explain','leadId',j.id)) r
  FROM (VALUES ('A','17000000-0000-4000-8000-0000000000a1'),('B','17000000-0000-4000-8000-0000000000b1'),
               ('C','17000000-0000-4000-8000-0000000000c1'),('D','17000000-0000-4000-8000-0000000000d1')) j(job,id);
SELECT pg_temp.check_result('Processor: AI Job in Progress move is explained with its quote',
  (SELECT r->'move'->>'status_to'='job_in_progress' AND r->'move'->>'status_from'='scheduled' AND r->'move'->>'message' LIKE '%Customer said: "Yes he came"%'
     AND r->'move'->>'by'='AI Job in Progress' AND r->>'status_source'='ai' FROM got WHERE job='A'));
SELECT pg_temp.check_result('Processor: last AI check is included',
  (SELECT r->'last_check'->>'decision'='not_yet' AND r->'last_check'->>'reason'='Tech has not said done' FROM got WHERE job='A'));
SELECT pg_temp.check_result('Processor: Payment Pending shows the completion line, not the older Job in Progress line',
  (SELECT r->'move'->>'status_to'='payment_pending' AND r->'move'->>'message' LIKE '%Technician said: "Job done"%' FROM got WHERE job='B'));
SELECT pg_temp.check_result('A status set by a person is not shown as an AI decision',
  (SELECT r->>'status_source' IS NULL AND jsonb_typeof(r->'move')='null' FROM got WHERE job='C'));
SELECT pg_temp.check_result('A correction line (no set_by) is not shown as an AI decision',
  (SELECT jsonb_typeof(r->'move')='null' AND jsonb_typeof(r->'last_check')='null' FROM got WHERE job='D'));
SELECT pg_temp.check_error('Bad lead id is refused',$q$SELECT public.job_start_monitor('{"action":"explain","leadId":"not-a-uuid"}')$q$,'22023');
SELECT pg_temp.check_error('Unknown lead is refused',$q$SELECT public.job_start_monitor('{"action":"explain","leadId":"17000000-0000-4000-8000-0000000000ff"}')$q$,'42501');
RESET ROLE;

SELECT set_config('request.jwt.claim.sub','17000000-0000-4000-8000-000000000001',true);
SET LOCAL ROLE authenticated;
SELECT pg_temp.check_result('Admin: explained',
  (public.job_start_monitor('{"action":"explain","leadId":"17000000-0000-4000-8000-0000000000b1"}')->'move'->>'status_to')='payment_pending');
SELECT pg_temp.check_result('Other actions unchanged: status still lists AI-moved jobs',
  (public.job_start_monitor('{"action":"status"}')->'rows') @> '[{"job_id":"EX-A","status_source":"ai"}]');
SELECT pg_temp.check_error('Unknown actions are still refused',$q$SELECT public.job_start_monitor('{"action":"explode"}')$q$,'22023');
RESET ROLE;

SELECT set_config('request.jwt.claim.sub','17000000-0000-4000-8000-000000000003',true);
SET LOCAL ROLE authenticated;
SELECT pg_temp.check_error('CS is refused (technician chats are Admin/Processor only)',
  $q$SELECT public.job_start_monitor('{"action":"explain","leadId":"17000000-0000-4000-8000-0000000000a1"}')$q$,'42501');
RESET ROLE;

SELECT set_config('request.jwt.claim.sub','17000000-0000-4000-8000-000000000004',true);
SET LOCAL ROLE authenticated;
SELECT pg_temp.check_error('Processor without Payment Pending in scope is refused',
  $q$SELECT public.job_start_monitor('{"action":"explain","leadId":"17000000-0000-4000-8000-0000000000b1"}')$q$,'42501');
SELECT pg_temp.check_result('Same processor can read an in-scope lead',
  (public.job_start_monitor('{"action":"explain","leadId":"17000000-0000-4000-8000-0000000000a1"}')->'move'->>'status_to')='job_in_progress');
RESET ROLE;

SELECT set_config('request.jwt.claim.sub','',true);
SET LOCAL ROLE anon;
SELECT pg_temp.check_error('Anonymous callers cannot run it',$q$SELECT public.job_start_monitor('{"action":"explain","leadId":"17000000-0000-4000-8000-0000000000a1"}')$q$,'42501');
RESET ROLE;

SELECT pg_temp.check_result('Explain wrote nothing (logs, leads, queue unchanged)',
  (SELECT b.logs=(SELECT count(*) FROM public.activity_logs)
     AND b.leads=(SELECT md5(string_agg(id::text||status||coalesce(status_source,''),',' ORDER BY id)) FROM public.leads)
     AND b.queue=(SELECT md5(string_agg(lead_id::text||state||generation,',' ORDER BY lead_id)) FROM marshmallow_private.job_start_queue)
   FROM before_counts b));

SELECT name,result FROM checks ORDER BY name;
ROLLBACK;
