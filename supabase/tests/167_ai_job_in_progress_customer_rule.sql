-- WRITE-BASED, ISOLATED ONLY. Never run against the shared production project.
-- Covers 20261231001500_ai_job_in_progress_customer_rule.sql: the customer's own
-- confirmation decides; a technician's word alone never moves a job.
BEGIN;
CREATE TEMP TABLE checks(name text,result text);
GRANT ALL ON checks TO authenticated,service_role;
CREATE FUNCTION pg_temp.check_result(label text,ok boolean) RETURNS void LANGUAGE sql AS $$
 INSERT INTO checks VALUES(label,CASE WHEN coalesce(ok,false) THEN 'PASS' ELSE 'FAIL' END);
$$;

-- G: only the customer confirms. H: only the technician. I: customer confirms but
-- the technician reports a problem. J: customer "quote" not in the chat.
INSERT INTO public.leads(id,job_id,customer_name,customer_phone,status,tech_name,tech_number,scheduled_date,scheduled_time_start,scheduled_time_end,customer_schedule_requirements,created_at)
SELECT v.id::uuid,v.job,v.name,v.phone,'scheduled','Synthetic tech','(555) 040-0001',(now() AT TIME ZONE 'America/New_York')::date-1,
  time '09:00',time '11:00','Agreed window',now()-interval '3 days'
FROM (VALUES
 ('16700000-0000-4000-8000-0000000000a1','JC-G','Gina Synthetic','(555) 040-0002'),
 ('16700000-0000-4000-8000-0000000000b1','JC-H','Hank Synthetic','(555) 040-0012'),
 ('16700000-0000-4000-8000-0000000000c1','JC-I','Ivy Synthetic','(555) 040-0022'),
 ('16700000-0000-4000-8000-0000000000d1','JC-J','Jon Synthetic','(555) 040-0032')) v(id,job,name,phone);
INSERT INTO public.quo_conversations(id,customer_number,number_id,last_message_time) VALUES
 ('16700000-0000-4000-8000-000000000101','+15550400001','16700000-0000-4000-8000-000000000999',now()-interval '1 hour'),
 ('16700000-0000-4000-8000-000000000102','+15550400002','16700000-0000-4000-8000-000000000999',now()-interval '1 hour'),
 ('16700000-0000-4000-8000-000000000122','+15550400022','16700000-0000-4000-8000-000000000999',now()-interval '1 hour'),
 ('16700000-0000-4000-8000-000000000132','+15550400032','16700000-0000-4000-8000-000000000999',now()-interval '1 hour');
INSERT INTO public.quo_messages(id,conversation_id,quo_message_id,sender,direction,text,message_time) VALUES
 (gen_random_uuid(),'16700000-0000-4000-8000-000000000101','t-h','customer','inbound','Talked to Hank, on my way',now()-interval '2 hours'),
 (gen_random_uuid(),'16700000-0000-4000-8000-000000000101','t-i','customer','inbound','Could not reach Ivy, nobody home',now()-interval '2 hours'),
 (gen_random_uuid(),'16700000-0000-4000-8000-000000000102','c-g','customer','inbound','Yes he came, he is working now',now()-interval '1 hour'),
 (gen_random_uuid(),'16700000-0000-4000-8000-000000000122','c-i','customer','inbound','Yes he called me',now()-interval '1 hour'),
 (gen_random_uuid(),'16700000-0000-4000-8000-000000000132','c-j','customer','inbound','What time is he coming?',now()-interval '1 hour');

SELECT pg_temp.check_result('Fixture mode is On',(SELECT mode='on' FROM marshmallow_private.job_start_config));

CREATE TEMP TABLE batch(value jsonb);
GRANT ALL ON batch TO service_role;
SET LOCAL ROLE service_role;
INSERT INTO batch SELECT public.claim_job_start_checks();
RESET ROLE;
CREATE FUNCTION pg_temp.finish(job text, result jsonb) RETURNS boolean LANGUAGE sql AS $$
  SELECT public.finish_job_start_check(jsonb_build_object('lead_id',r->>'lead_id','lease',r->>'lease','generation',(r->>'generation')::int,
    'config_changed_at',b.value->>'config_changed_at','result',result))
  FROM batch b, jsonb_array_elements(b.value->'rows') r WHERE r->>'job_id'=job;
$$;
GRANT EXECUTE ON FUNCTION pg_temp.finish(text,jsonb) TO service_role;
SET LOCAL ROLE service_role;
SELECT pg_temp.check_result('G finishes',pg_temp.finish('JC-G','{"decision":"checked","reason":"Customer only","customer_quote":"Yes he came, he is working now","blocked":false}'));
SELECT pg_temp.check_result('H finishes',pg_temp.finish('JC-H','{"decision":"checked","reason":"Tech only","tech_quote":"Talked to Hank, on my way","blocked":false}'));
SELECT pg_temp.check_result('I finishes',pg_temp.finish('JC-I','{"decision":"checked","reason":"Tech problem","customer_quote":"Yes he called me","blocked":true,"block_quote":"Could not reach Ivy, nobody home","block_side":"technician"}'));
SELECT pg_temp.check_result('J finishes',pg_temp.finish('JC-J','{"decision":"checked","reason":"Invented","customer_quote":"He arrived and started","blocked":false}'));
RESET ROLE;

CREATE FUNCTION pg_temp.outcome(job text) RETURNS TABLE(decision text,score int,applied boolean,status text,status_source text) LANGUAGE sql AS $$
  SELECT q.result->>'decision',(q.result->>'score')::int,(q.result->>'applied')::boolean,l.status::text,l.status_source::text
  FROM marshmallow_private.job_start_queue q JOIN public.leads l ON l.id=q.lead_id WHERE l.job_id=job;
$$;
SELECT pg_temp.check_result('Customer only: confirmed 100, moved with AI marker',
  (SELECT decision='confirmed' AND score=100 AND applied AND status='job_in_progress' AND status_source='ai' FROM pg_temp.outcome('JC-G')));
SELECT pg_temp.check_result('Customer only: agreed schedule unchanged',
  (SELECT scheduled_date=(now() AT TIME ZONE 'America/New_York')::date-1 AND scheduled_time_start='09:00' AND scheduled_time_end='11:00'
     AND customer_schedule_requirements='Agreed window' FROM public.leads WHERE job_id='JC-G'));
SELECT pg_temp.check_result('Customer only: activity log quotes the customer, no technician quote',
  EXISTS(SELECT 1 FROM public.activity_logs WHERE target_id='16700000-0000-4000-8000-0000000000a1' AND user_name='AI Job in Progress'
    AND details LIKE '%Customer said: %Yes he came, he is working now%' AND details NOT LIKE '%Technician said%'));
SELECT pg_temp.check_result('Technician only: suggestion 60, not moved',
  (SELECT decision='suggested' AND score=60 AND NOT applied AND status='scheduled' AND status_source IS NULL FROM pg_temp.outcome('JC-H')));
SELECT pg_temp.check_result('Technician only: no AI status change in the log',
  NOT EXISTS(SELECT 1 FROM public.activity_logs WHERE target_id='16700000-0000-4000-8000-0000000000b1' AND user_name='AI Job in Progress'));
SELECT pg_temp.check_result('Customer confirms but technician problem: blocked, not moved',
  (SELECT decision='blocked' AND score=0 AND NOT applied AND status='scheduled' FROM pg_temp.outcome('JC-I')));
SELECT pg_temp.check_result('Customer quote not in the chat: not yet, not moved',
  (SELECT decision='not_yet' AND score=0 AND NOT applied AND status='scheduled' FROM pg_temp.outcome('JC-J')));

SELECT name,result FROM checks;
ROLLBACK;
