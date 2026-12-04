-- WRITE-BASED, ISOLATED ONLY. Never run against the shared production project.
-- Covers 20261231001300_ai_job_in_progress_trial.sql: Trial mode never changes a
-- lead, and contact quotes older than the day before the appointment never count.
BEGIN;
CREATE TEMP TABLE checks(name text,result text);
GRANT ALL ON checks TO authenticated,service_role;
CREATE FUNCTION pg_temp.check_result(label text,ok boolean) RETURNS void LANGUAGE sql AS $$
 INSERT INTO checks VALUES(label,CASE WHEN coalesce(ok,false) THEN 'PASS' ELSE 'FAIL' END);
$$;
CREATE FUNCTION pg_temp.check_error(label text,statement text,code text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN EXECUTE statement; PERFORM pg_temp.check_result(label,false);
EXCEPTION WHEN OTHERS THEN PERFORM pg_temp.check_result(label,sqlstate=code); END $$;

INSERT INTO auth.users(id,email) VALUES ('16600000-0000-4000-8000-000000000001','trial-admin@example.invalid');
INSERT INTO public.profiles(id,full_name) VALUES ('16600000-0000-4000-8000-000000000001','Synthetic admin');
INSERT INTO public.user_roles(user_id,role) VALUES ('16600000-0000-4000-8000-000000000001','admin');
INSERT INTO public.leads(id,job_id,customer_name,customer_phone,status,tech_name,tech_number,scheduled_date,scheduled_time_start,created_at)
VALUES
 ('16600000-0000-4000-8000-0000000000e1','JT-E','Erin Synthetic','(555) 030-0002','scheduled','Synthetic tech','(555) 030-0001',
  (now() AT TIME ZONE 'America/New_York')::date-1,time '09:00',now()-interval '6 days'),
 ('16600000-0000-4000-8000-0000000000f1','JT-F','Fay Synthetic','(555) 030-0012','scheduled','Synthetic tech','(555) 030-0001',
  (now() AT TIME ZONE 'America/New_York')::date-1,time '09:00',now()-interval '6 days');
INSERT INTO public.quo_conversations(id,customer_number,number_id,last_message_time) VALUES
 ('16600000-0000-4000-8000-000000000101','+15550300001','16600000-0000-4000-8000-000000000999',now()-interval '1 hour'),
 ('16600000-0000-4000-8000-000000000102','+15550300002','16600000-0000-4000-8000-000000000999',now()-interval '1 hour'),
 ('16600000-0000-4000-8000-000000000112','+15550300012','16600000-0000-4000-8000-000000000999',now()-interval '1 hour');
INSERT INTO public.quo_messages(id,conversation_id,quo_message_id,sender,direction,text,message_time) VALUES
 (gen_random_uuid(),'16600000-0000-4000-8000-000000000101','t1','customer','inbound','Talked to Erin, on my way',now()-interval '2 hours'),
 (gen_random_uuid(),'16600000-0000-4000-8000-000000000101','t2','customer','inbound','Called Fay, agreed on Saturday',now()-interval '5 days'),
 (gen_random_uuid(),'16600000-0000-4000-8000-000000000102','c1','customer','inbound','Yes he called me',now()-interval '1 hour'),
 (gen_random_uuid(),'16600000-0000-4000-8000-000000000112','c2','customer','inbound','He texted me about the visit',now()-interval '5 days');

SELECT set_config('request.jwt.claim.sub','16600000-0000-4000-8000-000000000001',true);
SET LOCAL ROLE authenticated;
SELECT public.job_start_monitor('{"action":"configure","mode":"trial","reason":"Synthetic trial rollout"}'::jsonb
  || jsonb_build_object('expectedChangedAt',public.job_start_monitor('{"action":"status"}')->>'changed_at'));
SELECT pg_temp.check_result('Trial mode is saved',public.job_start_monitor('{"action":"status"}')->>'mode'='trial');
SELECT pg_temp.check_error('Unknown mode is rejected',$q$SELECT public.job_start_monitor('{"action":"configure","mode":"automatic","reason":"Unknown synthetic mode"}')$q$,'22023');
RESET ROLE;

CREATE TEMP TABLE batch(value jsonb);
GRANT ALL ON batch TO service_role;
SET LOCAL ROLE service_role;
INSERT INTO batch SELECT public.claim_job_start_checks();
RESET ROLE;
SELECT pg_temp.check_result('Trial still claims started jobs',(SELECT jsonb_array_length(value->'rows')>=2 FROM batch));
CREATE FUNCTION pg_temp.finish(job text, result jsonb) RETURNS boolean LANGUAGE sql AS $$
  SELECT public.finish_job_start_check(jsonb_build_object('lead_id',r->>'lead_id','lease',r->>'lease','generation',(r->>'generation')::int,
    'config_changed_at',b.value->>'config_changed_at','result',result))
  FROM batch b, jsonb_array_elements(b.value->'rows') r WHERE r->>'job_id'=job;
$$;
GRANT EXECUTE ON FUNCTION pg_temp.finish(text,jsonb) TO service_role;
SET LOCAL ROLE service_role;
SELECT pg_temp.finish('JT-E','{"decision":"checked","reason":"Both","tech_quote":"Talked to Erin, on my way","customer_quote":"Yes he called me","blocked":false}');
SELECT pg_temp.finish('JT-F','{"decision":"checked","reason":"Old","tech_quote":"Called Fay, agreed on Saturday","customer_quote":"He texted me about the visit","blocked":false}');
RESET ROLE;

SELECT pg_temp.check_result('Trial: both confirmed is recorded but the lead stays Scheduled',
  (SELECT q.result->>'decision'='confirmed' AND NOT (q.result->>'applied')::boolean AND q.result->>'mode'='trial' AND l.status='scheduled' AND l.status_source IS NULL
   FROM marshmallow_private.job_start_queue q JOIN public.leads l ON l.id=q.lead_id WHERE l.job_id='JT-E'));
SELECT pg_temp.check_result('Trial: no AI status change in the activity log',
  NOT EXISTS(SELECT 1 FROM public.activity_logs WHERE target_id='16600000-0000-4000-8000-0000000000e1' AND user_name='AI Job in Progress'));
SELECT pg_temp.check_result('Quotes from before the day before the appointment never count',
  (SELECT q.result->>'decision'='not_yet' AND (q.result->>'score')::int=0 AND q.result->>'tech_quote' IS NULL AND q.result->>'customer_quote' IS NULL
   FROM marshmallow_private.job_start_queue q JOIN public.leads l ON l.id=q.lead_id WHERE l.job_id='JT-F'));

SELECT set_config('request.jwt.claim.sub','16600000-0000-4000-8000-000000000001',true);
SET LOCAL ROLE authenticated;
SELECT pg_temp.check_error('A not-yet job cannot be accepted',$q$SELECT public.job_start_monitor('{"action":"accept","leadId":"16600000-0000-4000-8000-0000000000f1","generation":1}')$q$,'PT409');
SELECT public.job_start_monitor('{"action":"accept","leadId":"16600000-0000-4000-8000-0000000000e1","generation":1}');
RESET ROLE;
SELECT pg_temp.check_result('A person can accept a trial result: Job in Progress, no AI marker',
  (SELECT status='job_in_progress' AND status_source IS NULL FROM public.leads WHERE job_id='JT-E'));

SELECT name,result FROM checks;
ROLLBACK;
