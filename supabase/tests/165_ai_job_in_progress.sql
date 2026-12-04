-- WRITE-BASED, ISOLATED ONLY. Real triggers/service RPCs, synthetic fixtures,
-- rollback. Never run this harness against the shared production project.
-- Covers 20261231001200_ai_job_in_progress.sql.
BEGIN;
CREATE TEMP TABLE checks(name text,result text);
GRANT ALL ON checks TO authenticated,service_role;
CREATE FUNCTION pg_temp.check_result(label text,ok boolean) RETURNS void LANGUAGE sql AS $$
 INSERT INTO checks VALUES(label,CASE WHEN coalesce(ok,false) THEN 'PASS' ELSE 'FAIL' END);
$$;
CREATE FUNCTION pg_temp.check_error(label text,statement text,code text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN EXECUTE statement; PERFORM pg_temp.check_result(label,false);
EXCEPTION WHEN OTHERS THEN PERFORM pg_temp.check_result(label,sqlstate=code); END $$;
GRANT EXECUTE ON FUNCTION pg_temp.check_result(text,boolean) TO authenticated,service_role;

INSERT INTO auth.users(id,email) SELECT ('16500000-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid,'jobstart-'||n||'@example.invalid' FROM generate_series(1,5) n;
INSERT INTO public.profiles(id,full_name) SELECT id,'Synthetic '||right(id::text,1) FROM auth.users WHERE id::text LIKE '16500000-%';
INSERT INTO public.user_roles(user_id,role) VALUES
 ('16500000-0000-4000-8000-000000000001','admin'),('16500000-0000-4000-8000-000000000002','processor'),
 ('16500000-0000-4000-8000-000000000003','customer_service'),('16500000-0000-4000-8000-000000000005','cs_admin');

-- A: both confirm. C: only the technician. D: customer says no-show. B: starts tomorrow.
CREATE TEMP TABLE ny AS SELECT (now() AT TIME ZONE 'America/New_York')::date AS today;
INSERT INTO public.leads(id,job_id,customer_name,customer_phone,status,tech_name,tech_number,scheduled_date,scheduled_time_start,scheduled_time_end,customer_schedule_requirements,created_at,cs_tag)
SELECT v.id::uuid,v.job,v.name,v.phone,'scheduled','Synthetic tech',v.tech,(SELECT today FROM ny)+v.day,time '10:00',time '12:00','Agreed window',now()-interval '3 days',v.tag
FROM (VALUES
 ('16500000-0000-4000-8000-0000000000a1','JS-A','Alice Synthetic','(555) 020-0002','(555) 020-0001',-1,'booked'),
 ('16500000-0000-4000-8000-0000000000b1','JS-B','Bob Synthetic','(555) 020-0012','(555) 020-0001',1,NULL),
 ('16500000-0000-4000-8000-0000000000c1','JS-C','Carol Synthetic','(555) 020-0022','(555) 020-0001',-1,NULL),
 ('16500000-0000-4000-8000-0000000000d1','JS-D','Dana Synthetic','(555) 020-0032','(555) 020-0001',-1,NULL)) v(id,job,name,phone,tech,day,tag);
INSERT INTO public.quo_conversations(id,customer_number,number_id,last_message_time) VALUES
 ('16500000-0000-4000-8000-000000000101','+15550200001','16500000-0000-4000-8000-000000000999',now()-interval '2 hours'),
 ('16500000-0000-4000-8000-000000000102','+15550200002','16500000-0000-4000-8000-000000000999',now()-interval '2 hours'),
 ('16500000-0000-4000-8000-000000000122','+15550200022','16500000-0000-4000-8000-000000000999',now()-interval '2 hours'),
 ('16500000-0000-4000-8000-000000000132','+15550200032','16500000-0000-4000-8000-000000000999',now()-interval '2 hours');
INSERT INTO public.quo_messages(id,conversation_id,quo_message_id,sender,direction,text,message_time,raw_payload) VALUES
 (gen_random_uuid(),'16500000-0000-4000-8000-000000000101','m-t1','customer','inbound','Talked to Alice, heading there now',now()-interval '3 hours',NULL),
 (gen_random_uuid(),'16500000-0000-4000-8000-000000000101','m-t2','customer','inbound','Carol called, I am on my way',now()-interval '3 hours',NULL),
 (gen_random_uuid(),'16500000-0000-4000-8000-000000000102','m-c0','agent','outgoing','Did the technician call you?',now()-interval '4 hours',NULL),
 (gen_random_uuid(),'16500000-0000-4000-8000-000000000102','m-c1','customer','inbound','Yes he called me this morning',now()-interval '3 hours',NULL),
 (gen_random_uuid(),'16500000-0000-4000-8000-000000000132','m-d1','customer','inbound','He never showed up',now()-interval '3 hours',NULL),
 -- A call transcript in the customer's chat: only the customer's number is the customer.
 (gen_random_uuid(),'16500000-0000-4000-8000-000000000122','call-1:call.transcript.completed',NULL,NULL,NULL,now()-interval '3 hours',
  '{"data":{"object":{"dialogue":[{"userId":"u1","content":"Did our technician reach you?"},{"identifier":"+15550200022","content":"Yes he texted me"}]}}}');

SELECT pg_temp.check_result('Installs ON',(SELECT mode='on' FROM marshmallow_private.job_start_config));
SELECT pg_temp.check_result('New lead has no AI status marker',(SELECT bool_and(status_source IS NULL) FROM public.leads WHERE job_id LIKE 'JS-%'));

-- Authorization
SELECT set_config('request.jwt.claim.sub','16500000-0000-4000-8000-000000000003',true);
SET LOCAL ROLE authenticated;
SELECT pg_temp.check_error('Browser cannot claim the worker',$q$SELECT public.claim_job_start_checks()$q$,'42501');
SELECT pg_temp.check_error('Browser cannot forge a finish',$q$SELECT public.finish_job_start_check('{}')$q$,'42501');
SELECT pg_temp.check_error('CS cannot read the monitor',$q$SELECT public.job_start_monitor('{"action":"status"}')$q$,'42501');
RESET ROLE;
SELECT set_config('request.jwt.claim.sub','16500000-0000-4000-8000-000000000005',true);
SET LOCAL ROLE authenticated;
SELECT pg_temp.check_error('CS Admin cannot read technician evidence',$q$SELECT public.job_start_monitor('{"action":"status"}')$q$,'42501');
RESET ROLE;
SELECT set_config('request.jwt.claim.sub','16500000-0000-4000-8000-000000000002',true);
SET LOCAL ROLE authenticated;
SELECT pg_temp.check_error('Client cannot set the AI marker',$q$DO $x$ BEGIN UPDATE public.leads SET status_source='ai' WHERE job_id='JS-B'; IF (SELECT status_source FROM public.leads WHERE job_id='JS-B') IS NULL THEN RAISE EXCEPTION USING errcode='P0001'; END IF; END $x$$q$,'P0001');
SELECT pg_temp.check_error('Processor cannot change the setting',$q$SELECT public.job_start_monitor('{"action":"configure","mode":"off","reason":"Processor attempted change"}')$q$,'42501');
RESET ROLE;

-- Claim
CREATE TEMP TABLE batch(value jsonb);
GRANT ALL ON batch TO service_role;
SET LOCAL ROLE service_role;
INSERT INTO batch SELECT public.claim_job_start_checks();
RESET ROLE;
CREATE FUNCTION pg_temp.row_for(job text) RETURNS jsonb LANGUAGE sql AS $$
  SELECT r FROM batch, jsonb_array_elements(value->'rows') r WHERE r->>'job_id'=job;
$$;
CREATE FUNCTION pg_temp.finish(job text, result jsonb) RETURNS boolean LANGUAGE sql AS $$
  SELECT public.finish_job_start_check(jsonb_build_object('lead_id',r->>'lead_id','lease',r->>'lease','generation',(r->>'generation')::int,
    'mode',b.value->>'mode','config_changed_at',b.value->>'config_changed_at','result',result))
  FROM batch b, pg_temp.row_for(job) r;
$$;
GRANT EXECUTE ON FUNCTION pg_temp.finish(text,jsonb), pg_temp.row_for(text) TO service_role;
SELECT pg_temp.check_result('Claims the three started jobs',(SELECT jsonb_array_length(value->'rows')=3 FROM batch));
SELECT pg_temp.check_result('A job that starts tomorrow is not claimed',pg_temp.row_for('JS-B') IS NULL);
SELECT pg_temp.check_result('Claim carries the technician chat',(SELECT pg_temp.row_for('JS-A')->'tech_messages' @> '[{"text":"Talked to Alice, heading there now"}]'));
SELECT pg_temp.check_result('Claim carries the customer chat, not the technician chat',
  (SELECT r->'customer_messages' @> '[{"text":"Yes he called me this morning"}]' AND NOT r->'customer_messages' @> '[{"text":"Talked to Alice, heading there now"}]' FROM pg_temp.row_for('JS-A') r));
SELECT pg_temp.check_result('Claim names the technician''s other jobs',(SELECT pg_temp.row_for('JS-A')->'other_jobs' @> '[{"job_id":"JS-C"}]'));

SET LOCAL ROLE service_role;
SELECT pg_temp.check_result('Stale lease is refused',public.finish_job_start_check(jsonb_build_object('lead_id','16500000-0000-4000-8000-0000000000a1',
  'lease',gen_random_uuid(),'generation',1,'config_changed_at',(SELECT value->>'config_changed_at' FROM batch),'result','{"decision":"checked","reason":"x"}'::jsonb)) IS FALSE);
-- A: both sides, verbatim -> automatic move with AI marker.
SELECT pg_temp.check_result('A finishes',pg_temp.finish('JS-A','{"decision":"checked","reason":"Both confirmed","tech_quote":"Talked to Alice, heading there now","customer_quote":"Yes he called me this morning","blocked":false}'));
-- C: technician real, customer quote invented and our team's words -> only 60.
SELECT pg_temp.check_result('C finishes',pg_temp.finish('JS-C','{"decision":"checked","reason":"Tech only","tech_quote":"Carol called, I am on my way","customer_quote":"Did the technician call you?","blocked":false}'));
-- D: customer's own problem words -> blocked.
SELECT pg_temp.check_result('D finishes',pg_temp.finish('JS-D','{"decision":"checked","reason":"No show","customer_quote":"He never showed up","blocked":true,"block_quote":"He never showed up","block_side":"customer"}'));
RESET ROLE;

SELECT pg_temp.check_result('Both confirmed: status is Job in Progress with AI marker',
  (SELECT status='job_in_progress' AND status_source='ai' AND cs_tag IS NULL AND last_edited_by_name='AI Job in Progress' FROM public.leads WHERE job_id='JS-A'));
SELECT pg_temp.check_result('Agreed schedule is unchanged',
  (SELECT scheduled_date=(SELECT today FROM ny)-1 AND scheduled_time_start='10:00' AND scheduled_time_end='12:00' AND customer_schedule_requirements='Agreed window' FROM public.leads WHERE job_id='JS-A'));
SELECT pg_temp.check_result('AI move is in the activity log',EXISTS(SELECT 1 FROM public.activity_logs WHERE target_id='16500000-0000-4000-8000-0000000000a1'
  AND action='status_changed' AND user_name='AI Job in Progress' AND user_id IS NULL AND details LIKE '%"status_to": "job_in_progress"%'));
SELECT pg_temp.check_result('Result records score 100 and applied',
  (SELECT result->>'decision'='confirmed' AND (result->>'score')::int=100 AND (result->>'applied')::boolean FROM marshmallow_private.job_start_queue WHERE lead_id='16500000-0000-4000-8000-0000000000a1'));
SELECT pg_temp.check_result('One side only: suggestion, status unchanged, invented quote dropped',
  (SELECT q.result->>'decision'='suggested' AND (q.result->>'score')::int=60 AND q.result->>'customer_quote' IS NULL AND l.status='scheduled'
   FROM marshmallow_private.job_start_queue q JOIN public.leads l ON l.id=q.lead_id WHERE l.job_id='JS-C'));
SELECT pg_temp.check_result('Verified problem: blocked, status unchanged',
  (SELECT q.result->>'decision'='blocked' AND (q.result->>'score')::int=0 AND l.status='scheduled'
   FROM marshmallow_private.job_start_queue q JOIN public.leads l ON l.id=q.lead_id WHERE l.job_id='JS-D'));

-- Accepting a suggestion (Processor)
SELECT set_config('request.jwt.claim.sub','16500000-0000-4000-8000-000000000002',true);
SET LOCAL ROLE authenticated;
SELECT pg_temp.check_result('Processor sees checked jobs',(SELECT (s->>'total')::int=3 AND NOT (s->>'can_configure')::boolean FROM (SELECT public.job_start_monitor('{"action":"status"}') s) x));
SELECT pg_temp.check_error('Accept with an old revision is refused',$q$SELECT public.job_start_monitor('{"action":"accept","leadId":"16500000-0000-4000-8000-0000000000c1","generation":99}')$q$,'PT409');
SELECT pg_temp.check_error('A blocked job cannot be accepted',$q$SELECT public.job_start_monitor('{"action":"accept","leadId":"16500000-0000-4000-8000-0000000000d1","generation":1}')$q$,'PT409');
SELECT public.job_start_monitor('{"action":"accept","leadId":"16500000-0000-4000-8000-0000000000c1","generation":1}');
RESET ROLE;
SELECT pg_temp.check_result('Accepted suggestion: Job in Progress, no AI marker, person recorded',
  (SELECT status='job_in_progress' AND status_source IS NULL AND last_edited_by='16500000-0000-4000-8000-000000000002' FROM public.leads WHERE job_id='JS-C'));
SELECT pg_temp.check_result('Accept is in the activity log under the person',EXISTS(SELECT 1 FROM public.activity_logs WHERE target_id='16500000-0000-4000-8000-0000000000c1'
  AND user_id='16500000-0000-4000-8000-000000000002' AND action='status_changed'));
SET LOCAL ROLE authenticated;
SELECT pg_temp.check_error('Accepting twice is refused',$q$SELECT public.job_start_monitor('{"action":"accept","leadId":"16500000-0000-4000-8000-0000000000c1","generation":1}')$q$,'PT409');
RESET ROLE;

-- A person's later status change clears the AI marker.
UPDATE public.leads SET status='payment_pending' WHERE job_id='JS-A';
SELECT pg_temp.check_result('Manual status change clears the AI marker',(SELECT status_source IS NULL FROM public.leads WHERE job_id='JS-A'));

-- New activity re-queues a checked job; an unverifiable problem claim never moves it.
INSERT INTO public.quo_messages(id,conversation_id,quo_message_id,sender,direction,text,message_time) VALUES
 (gen_random_uuid(),'16500000-0000-4000-8000-000000000132','m-d2','customer','inbound','Sorry, he came now',now());
UPDATE public.quo_conversations SET last_message_time=now() WHERE id='16500000-0000-4000-8000-000000000132';
DELETE FROM batch;
SET LOCAL ROLE service_role;
INSERT INTO batch SELECT public.claim_job_start_checks();
SELECT pg_temp.check_result('New customer message re-queues the blocked job only',(SELECT jsonb_array_length(value->'rows')=1 FROM batch) AND pg_temp.row_for('JS-D') IS NOT NULL);
SELECT pg_temp.finish('JS-D','{"decision":"checked","reason":"x","blocked":true,"block_quote":"made up words","block_side":"technician","tech_quote":"Talked to Alice, heading there now"}');
RESET ROLE;
SELECT pg_temp.check_result('Unverified problem claim: needs review, no move',
  (SELECT q.result->>'decision'='needs_review' AND l.status='scheduled' FROM marshmallow_private.job_start_queue q JOIN public.leads l ON l.id=q.lead_id WHERE l.job_id='JS-D'));

-- Call transcript lines of the customer count; our team's line does not.
SELECT pg_temp.check_result('Customer call line verifies',(SELECT marshmallow_private.job_start_quote_ok(l,'customer',now()-interval '1 day','Yes he texted me') FROM public.leads l WHERE job_id='JS-C'));
SELECT pg_temp.check_result('Our team call line does not verify',(SELECT NOT marshmallow_private.job_start_quote_ok(l,'customer',now()-interval '1 day','Did our technician reach you?') FROM public.leads l WHERE job_id='JS-C'));
SELECT pg_temp.check_result('Technician words never verify as the customer',(SELECT NOT marshmallow_private.job_start_quote_ok(l,'customer',now()-interval '1 day','Talked to Alice') FROM public.leads l WHERE job_id='JS-A'));

-- Off is a kill switch.
SELECT set_config('request.jwt.claim.sub','16500000-0000-4000-8000-000000000001',true);
SET LOCAL ROLE authenticated;
SELECT pg_temp.check_error('Configure needs a reason',$q$SELECT public.job_start_monitor('{"action":"configure","mode":"off","reason":"short"}')$q$,'22023');
SELECT public.job_start_monitor('{"action":"configure","mode":"off","reason":"Synthetic kill switch test"}');
RESET ROLE;
SET LOCAL ROLE service_role;
SELECT pg_temp.check_result('Off: worker claims nothing',jsonb_array_length(public.claim_job_start_checks()->'rows')=0);
RESET ROLE;

SELECT name,result FROM checks;
ROLLBACK;
