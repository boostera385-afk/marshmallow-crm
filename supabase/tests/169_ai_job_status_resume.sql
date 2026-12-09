-- WRITE-BASED, ISOLATED ONLY. Never run against the shared production project.
-- Covers 20261231001900_ai_job_status_resume.sql (+ 20261231002000 resume):
--   * customer confirms -> Job in Progress (AI), alert says it was AI;
--   * technician only -> suggestion alert for Admin/Processor, sent once,
--     accepted from the pop-up (no generation), closes itself;
--   * technician says completed -> Payment Pending (AI) from Job in Progress or
--     Scheduled, with log and alert; wording, invented quotes, the customer's
--     words, problems and pending approvals never move a job.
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

-- 1 admin, 2 processor, 3 CS.
INSERT INTO auth.users(id,email) SELECT ('16900000-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid,'jobstatus-'||n||'@example.invalid' FROM generate_series(1,3) n;
INSERT INTO public.profiles(id,full_name) SELECT id,'Synthetic '||right(id::text,1) FROM auth.users WHERE id::text LIKE '16900000-%';
INSERT INTO public.user_roles(user_id,role) VALUES
 ('16900000-0000-4000-8000-000000000001','admin'),('16900000-0000-4000-8000-000000000002','processor'),
 ('16900000-0000-4000-8000-000000000003','customer_service');

SELECT pg_temp.check_result('Resume migration: mode is On',(SELECT mode='on' FROM marshmallow_private.job_start_config));
SELECT pg_temp.check_result('Resume is audited',EXISTS(SELECT 1 FROM public.activity_logs WHERE action='job_start_monitor_configure' AND details LIKE 'Mode on: resumed%'));

-- Completion wording (defence in depth).
SELECT pg_temp.check_result('Wording: "Job done" and "Finished the job" are completed',
  marshmallow_private.job_start_completed_wording('Job done') AND marshmallow_private.job_start_completed_wording('Finished the job, all good'));
SELECT pg_temp.check_result('Wording: almost / will / coming back / question / not are not completed',
  NOT marshmallow_private.job_start_completed_wording('almost done')
  AND NOT marshmallow_private.job_start_completed_wording('will be done tomorrow')
  AND NOT marshmallow_private.job_start_completed_wording('done for today, coming back tomorrow')
  AND NOT marshmallow_private.job_start_completed_wording('is it done?')
  AND NOT marshmallow_private.job_start_completed_wording('not done yet')
  AND NOT marshmallow_private.job_start_completed_wording(NULL));

-- K: Scheduled, customer confirms. L: Scheduled, technician only. M: In Progress,
-- technician says completed. N: Scheduled, technician says completed. O: In
-- Progress, "almost done". P: In Progress, invented completion. Q: In Progress,
-- completed but the customer reports a problem. S: In Progress, only the customer
-- says done. R: In Progress with a pending payment request (not eligible).
INSERT INTO public.leads(id,job_id,customer_name,customer_phone,status,tech_name,tech_number,scheduled_date,scheduled_time_start,scheduled_time_end,customer_schedule_requirements,created_at)
SELECT v.id::uuid,v.job,v.name,v.phone,v.status,'Synthetic tech','(555) 060-0001',(now() AT TIME ZONE 'America/New_York')::date-1,
  time '09:00',time '11:00','Agreed window',now()-interval '3 days'
FROM (VALUES
 ('16900000-0000-4000-8000-0000000000a1','JR-K','Kim Synthetic','(555) 060-0002','scheduled'),
 ('16900000-0000-4000-8000-0000000000b1','JR-L','Lou Synthetic','(555) 060-0012','scheduled'),
 ('16900000-0000-4000-8000-0000000000c1','JR-M','Mia Synthetic','(555) 060-0022','job_in_progress'),
 ('16900000-0000-4000-8000-0000000000d1','JR-N','Nora Synthetic','(555) 060-0032','scheduled'),
 ('16900000-0000-4000-8000-0000000000e1','JR-O','Olga Synthetic','(555) 060-0042','job_in_progress'),
 ('16900000-0000-4000-8000-0000000000f1','JR-P','Pat Synthetic','(555) 060-0052','job_in_progress'),
 ('16900000-0000-4000-8000-0000000000a2','JR-Q','Quinn Synthetic','(555) 060-0062','job_in_progress'),
 ('16900000-0000-4000-8000-0000000000b2','JR-S','Sam Synthetic','(555) 060-0072','job_in_progress'),
 ('16900000-0000-4000-8000-0000000000c2','JR-R','Rae Synthetic','(555) 060-0082','job_in_progress')) v(id,job,name,phone,status);
INSERT INTO public.lead_payment_requests(lead_id,status) VALUES ('16900000-0000-4000-8000-0000000000c2','pending');
INSERT INTO public.quo_conversations(id,customer_number,number_id,last_message_time) VALUES
 ('16900000-0000-4000-8000-000000000101','+15550600001','16900000-0000-4000-8000-000000000999',now()-interval '1 hour'),
 ('16900000-0000-4000-8000-000000000102','+15550600002','16900000-0000-4000-8000-000000000999',now()-interval '1 hour'),
 ('16900000-0000-4000-8000-000000000162','+15550600062','16900000-0000-4000-8000-000000000999',now()-interval '1 hour'),
 ('16900000-0000-4000-8000-000000000172','+15550600072','16900000-0000-4000-8000-000000000999',now()-interval '1 hour');
INSERT INTO public.quo_messages(id,conversation_id,quo_message_id,sender,direction,text,message_time) VALUES
 (gen_random_uuid(),'16900000-0000-4000-8000-000000000101','t-l','customer','inbound','Talked to Lou, heading there',now()-interval '2 hours'),
 (gen_random_uuid(),'16900000-0000-4000-8000-000000000101','t-m','customer','inbound','Mia job done',now()-interval '2 hours'),
 (gen_random_uuid(),'16900000-0000-4000-8000-000000000101','t-n','customer','inbound','Finished Nora job, all good',now()-interval '2 hours'),
 (gen_random_uuid(),'16900000-0000-4000-8000-000000000101','t-o','customer','inbound','Almost done at Olga, coming back tomorrow',now()-interval '2 hours'),
 (gen_random_uuid(),'16900000-0000-4000-8000-000000000101','t-q','customer','inbound','Quinn job completed',now()-interval '2 hours'),
 (gen_random_uuid(),'16900000-0000-4000-8000-000000000101','t-our','agent','outgoing','Is Sam job done',now()-interval '2 hours'),
 (gen_random_uuid(),'16900000-0000-4000-8000-000000000102','c-k','customer','inbound','Yes he came, he is working now',now()-interval '1 hour'),
 (gen_random_uuid(),'16900000-0000-4000-8000-000000000162','c-q','customer','inbound','The leak is still there, he did not fix it',now()-interval '1 hour'),
 (gen_random_uuid(),'16900000-0000-4000-8000-000000000172','c-s','customer','inbound','He is done',now()-interval '1 hour');

-- Claim (5 per call): two calls take every eligible job.
CREATE TEMP TABLE batch(value jsonb);
GRANT ALL ON batch TO service_role;
SET LOCAL ROLE service_role;
INSERT INTO batch SELECT public.claim_job_start_checks();
INSERT INTO batch SELECT public.claim_job_start_checks();
RESET ROLE;
CREATE FUNCTION pg_temp.row_for(job text) RETURNS jsonb LANGUAGE sql AS $$
  SELECT r FROM batch, jsonb_array_elements(value->'rows') r WHERE r->>'job_id'=job LIMIT 1;
$$;
CREATE FUNCTION pg_temp.finish(job text, result jsonb) RETURNS boolean LANGUAGE sql AS $$
  SELECT public.finish_job_start_check(jsonb_build_object('lead_id',r->>'lead_id','lease',r->>'lease','generation',(r->>'generation')::int,
    'config_changed_at',b.value->>'config_changed_at','result',result))
  FROM batch b, jsonb_array_elements(b.value->'rows') r WHERE r->>'job_id'=job;
$$;
GRANT EXECUTE ON FUNCTION pg_temp.finish(text,jsonb), pg_temp.row_for(text) TO service_role;
SELECT pg_temp.check_result('Job in Progress leads are claimed for the completion check',pg_temp.row_for('JR-M') IS NOT NULL AND pg_temp.row_for('JR-O') IS NOT NULL);
SELECT pg_temp.check_result('A job with a pending payment request is not claimed',pg_temp.row_for('JR-R') IS NULL);

SET LOCAL ROLE service_role;
SELECT pg_temp.check_result('K finishes',pg_temp.finish('JR-K','{"decision":"checked","reason":"Customer","customer_quote":"Yes he came, he is working now","blocked":false}'));
SELECT pg_temp.check_result('L finishes',pg_temp.finish('JR-L','{"decision":"checked","reason":"Tech only","tech_quote":"Talked to Lou, heading there","blocked":false}'));
SELECT pg_temp.check_result('M finishes',pg_temp.finish('JR-M','{"decision":"checked","reason":"Done","completed_quote":"Mia job done","blocked":false}'));
SELECT pg_temp.check_result('N finishes',pg_temp.finish('JR-N','{"decision":"checked","reason":"Done","completed_quote":"Finished Nora job, all good","blocked":false}'));
SELECT pg_temp.check_result('O finishes',pg_temp.finish('JR-O','{"decision":"checked","reason":"Almost","completed_quote":"Almost done at Olga, coming back tomorrow","blocked":false}'));
SELECT pg_temp.check_result('P finishes',pg_temp.finish('JR-P','{"decision":"checked","reason":"Invented","completed_quote":"Pat job done","blocked":false}'));
SELECT pg_temp.check_result('Q finishes',pg_temp.finish('JR-Q','{"decision":"checked","reason":"Problem","completed_quote":"Quinn job completed","blocked":true,"block_quote":"The leak is still there, he did not fix it","block_side":"customer"}'));
SELECT pg_temp.check_result('S finishes',pg_temp.finish('JR-S','{"decision":"checked","reason":"Customer done","completed_quote":"He is done","blocked":false}'));
RESET ROLE;

CREATE FUNCTION pg_temp.outcome(job text) RETURNS TABLE(decision text,applied boolean,moved_to text,status text,status_source text) LANGUAGE sql AS $$
  SELECT q.result->>'decision',(q.result->>'applied')::boolean,q.result->>'moved_to',l.status::text,l.status_source::text
  FROM marshmallow_private.job_start_queue q JOIN public.leads l ON l.id=q.lead_id WHERE l.job_id=job;
$$;
CREATE FUNCTION pg_temp.alerts(job text, k text) RETURNS integer LANGUAGE sql AS $$
  SELECT count(*)::int FROM public.notifications n JOIN public.leads l ON l.id=n.lead_id WHERE l.job_id=job AND n.kind=k AND NOT n.read;
$$;

-- Rule 1: customer confirms.
SELECT pg_temp.check_result('Customer confirms: Job in Progress with AI marker',
  (SELECT decision='confirmed' AND applied AND moved_to='job_in_progress' AND status='job_in_progress' AND status_source='ai' FROM pg_temp.outcome('JR-K')));
SELECT pg_temp.check_result('Customer confirms: one Job in Progress alert each for Admin and Processor, saying AI moved it',
  (SELECT count(*)=2 AND bool_and(message LIKE 'AI moved "Kim Synthetic" (JR-K) to Job in Progress%') FROM public.notifications
   WHERE lead_id='16900000-0000-4000-8000-0000000000a1' AND kind='job_in_progress' AND NOT read));

-- Rule 2: technician only -> suggestion alert.
SELECT pg_temp.check_result('Technician only: suggestion, lead not moved',
  (SELECT decision='suggested' AND NOT applied AND status='scheduled' AND status_source IS NULL FROM pg_temp.outcome('JR-L')));
SELECT pg_temp.check_result('Technician only: AI suggestion alert for Admin and Processor only',
  (SELECT count(*)=2 AND bool_and(title='[AI] Suggestion: Job in Progress' AND message LIKE '%Talked to Lou, heading there%')
     AND NOT bool_or(user_id='16900000-0000-4000-8000-000000000003') FROM public.notifications
   WHERE lead_id='16900000-0000-4000-8000-0000000000b1' AND kind='ai_job_suggestion'));

-- Rule 3: technician says completed -> Payment Pending.
SELECT pg_temp.check_result('In Progress + technician completed: Payment Pending with AI marker',
  (SELECT decision='completed' AND applied AND moved_to='payment_pending' AND status='payment_pending' AND status_source='ai' FROM pg_temp.outcome('JR-M')));
SELECT pg_temp.check_result('Payment Pending: activity log quotes the technician',
  EXISTS(SELECT 1 FROM public.activity_logs WHERE target_id='16900000-0000-4000-8000-0000000000c1' AND user_name='AI Payment Pending'
    AND user_id IS NULL AND details LIKE '%"status_to": "payment_pending"%' AND details LIKE '%Technician said: %Mia job done%'));
SELECT pg_temp.check_result('Payment Pending: AI alert for Admin and Processor',
  pg_temp.alerts('JR-M','ai_payment_pending')=2
  AND (SELECT bool_and(title='[AI] Payment Pending') FROM public.notifications WHERE lead_id='16900000-0000-4000-8000-0000000000c1' AND kind='ai_payment_pending'));
SELECT pg_temp.check_result('Payment Pending: the old Job in Progress alerts closed',pg_temp.alerts('JR-M','job_in_progress')=0
  AND EXISTS(SELECT 1 FROM public.notifications WHERE lead_id='16900000-0000-4000-8000-0000000000c1' AND kind='job_in_progress' AND resolved_at IS NOT NULL));
SELECT pg_temp.check_result('Scheduled + technician completed: straight to Payment Pending (AI)',
  (SELECT decision='completed' AND applied AND status='payment_pending' AND status_source='ai' FROM pg_temp.outcome('JR-N')));
SELECT pg_temp.check_result('Payment Pending: agreed schedule unchanged',
  (SELECT bool_and(scheduled_date=(now() AT TIME ZONE 'America/New_York')::date-1 AND scheduled_time_start='09:00' AND scheduled_time_end='11:00'
     AND customer_schedule_requirements='Agreed window') FROM public.leads WHERE job_id IN ('JR-M','JR-N')));
SELECT pg_temp.check_result('"Almost done, coming back" does not move the job',
  (SELECT decision='not_yet' AND NOT applied AND status='job_in_progress' AND status_source IS NULL FROM pg_temp.outcome('JR-O')));
SELECT pg_temp.check_result('A completion quote that is not in the chat does not move the job',
  (SELECT decision='not_yet' AND NOT applied AND status='job_in_progress' FROM pg_temp.outcome('JR-P')));
SELECT pg_temp.check_result('Completed but the customer reports a problem: blocked, not moved',
  (SELECT decision='blocked' AND NOT applied AND status='job_in_progress' FROM pg_temp.outcome('JR-Q')));
SELECT pg_temp.check_result('Only the customer says done: not moved (the technician''s words decide)',
  (SELECT decision='not_yet' AND NOT applied AND status='job_in_progress' FROM pg_temp.outcome('JR-S')));
SELECT pg_temp.check_result('AI never sets Paid / Partial Paid / Cancelled',
  NOT EXISTS(SELECT 1 FROM public.leads WHERE job_id LIKE 'JR-%' AND status IN ('paid','partial_paid','cancelled')));
SELECT pg_temp.check_result('No AI alert for jobs that did not move',
  (SELECT pg_temp.alerts('JR-O','ai_payment_pending')+pg_temp.alerts('JR-P','ai_payment_pending')+pg_temp.alerts('JR-Q','ai_payment_pending')+pg_temp.alerts('JR-S','ai_payment_pending'))=0);

-- The panel lists AI-moved Payment Pending jobs.
SELECT set_config('request.jwt.claim.sub','16900000-0000-4000-8000-000000000002',true);
SET LOCAL ROLE authenticated;
SELECT pg_temp.check_result('Panel lists the AI-moved Payment Pending jobs',
  (SELECT s->'rows' @> '[{"job_id":"JR-M","status":"payment_pending","status_source":"ai"}]' FROM (SELECT public.job_start_monitor('{"action":"status"}') s) x));
SELECT pg_temp.check_result('Check again works for a Job in Progress lead',(public.job_start_monitor('{"action":"retry","leadId":"16900000-0000-4000-8000-0000000000e1"}')->>'saved')='true');
RESET ROLE;

-- The same suggestion again is not re-sent; a person dismissing it is respected.
UPDATE public.notifications SET read=true WHERE lead_id='16900000-0000-4000-8000-0000000000b1' AND kind='ai_job_suggestion' AND user_id='16900000-0000-4000-8000-000000000001';
UPDATE marshmallow_private.job_start_queue SET generation=generation+1,state='pending',available_at=now(),attempts=0,lease=NULL,lease_until=NULL
  WHERE lead_id='16900000-0000-4000-8000-0000000000b1';
DELETE FROM batch;
SET LOCAL ROLE service_role;
INSERT INTO batch SELECT public.claim_job_start_checks();
SELECT pg_temp.finish('JR-L','{"decision":"checked","reason":"Tech only","tech_quote":"Talked to Lou, heading there","blocked":false}');
RESET ROLE;
SELECT pg_temp.check_result('Same suggestion again: not re-sent, dismissed alert stays dismissed',
  (SELECT count(*)=2 FROM public.notifications WHERE lead_id='16900000-0000-4000-8000-0000000000b1' AND kind='ai_job_suggestion')
  AND pg_temp.alerts('JR-L','ai_job_suggestion')=1);

-- Accept from the pop-up (no generation): Processor.
SELECT set_config('request.jwt.claim.sub','16900000-0000-4000-8000-000000000003',true);
SET LOCAL ROLE authenticated;
SELECT pg_temp.check_error('CS cannot accept a suggestion',$q$SELECT public.job_start_monitor('{"action":"accept","leadId":"16900000-0000-4000-8000-0000000000b1"}')$q$,'42501');
RESET ROLE;
SELECT set_config('request.jwt.claim.sub','16900000-0000-4000-8000-000000000002',true);
SET LOCAL ROLE authenticated;
SELECT pg_temp.check_error('A job that is not a suggestion cannot be accepted',$q$SELECT public.job_start_monitor('{"action":"accept","leadId":"16900000-0000-4000-8000-0000000000e1"}')$q$,'PT409');
SELECT public.job_start_monitor('{"action":"accept","leadId":"16900000-0000-4000-8000-0000000000b1"}');
SELECT pg_temp.check_error('Accepting twice is refused',$q$SELECT public.job_start_monitor('{"action":"accept","leadId":"16900000-0000-4000-8000-0000000000b1"}')$q$,'PT409');
RESET ROLE;
SELECT pg_temp.check_result('Accepted from the pop-up: Job in Progress, no AI marker, person recorded',
  (SELECT status='job_in_progress' AND status_source IS NULL AND last_edited_by='16900000-0000-4000-8000-000000000002' FROM public.leads WHERE job_id='JR-L'));
SELECT pg_temp.check_result('Accepted: the suggestion alert closed for everyone',pg_temp.alerts('JR-L','ai_job_suggestion')=0);

-- A later check that no longer suggests closes the alert.
DELETE FROM batch;
UPDATE public.leads SET status='scheduled' WHERE job_id='JR-L';
-- The last saved result was not a suggestion; the next one is.
UPDATE marshmallow_private.job_start_queue SET generation=generation+1,state='pending',available_at=now(),attempts=0,lease=NULL,lease_until=NULL,
  result='{"decision":"not_yet","score":0,"applied":false}' WHERE lead_id='16900000-0000-4000-8000-0000000000b1';
SET LOCAL ROLE service_role;
INSERT INTO batch SELECT public.claim_job_start_checks();
SELECT pg_temp.finish('JR-L','{"decision":"checked","reason":"Tech only","tech_quote":"Talked to Lou, heading there","blocked":false}');
RESET ROLE;
SELECT pg_temp.check_result('Result becomes a suggestion again: alert sent again',pg_temp.alerts('JR-L','ai_job_suggestion')=2);
UPDATE marshmallow_private.job_start_queue SET generation=generation+1,state='pending',available_at=now(),attempts=0,lease=NULL,lease_until=NULL
  WHERE lead_id='16900000-0000-4000-8000-0000000000b1';
DELETE FROM batch;
SET LOCAL ROLE service_role;
INSERT INTO batch SELECT public.claim_job_start_checks();
SELECT pg_temp.finish('JR-L','{"decision":"checked","reason":"Nothing"}');
RESET ROLE;
SELECT pg_temp.check_result('A later check without a suggestion closes the alert',pg_temp.alerts('JR-L','ai_job_suggestion')=0);

-- Payment Pending alert closes when the lead moves on.
UPDATE public.leads SET status='job_done' WHERE job_id='JR-M';
SELECT pg_temp.check_result('Lead leaves Payment Pending: AI alert closed, AI marker cleared',
  pg_temp.alerts('JR-M','ai_payment_pending')=0 AND (SELECT status_source IS NULL FROM public.leads WHERE job_id='JR-M'));

-- Trial: a completion is recorded, nothing moves.
UPDATE marshmallow_private.job_start_config SET mode='trial', changed_at=clock_timestamp() WHERE id;
UPDATE marshmallow_private.job_start_queue SET generation=generation+1,state='pending',available_at=now(),attempts=0,lease=NULL,lease_until=NULL
  WHERE lead_id='16900000-0000-4000-8000-0000000000a2';
UPDATE public.quo_messages SET text='Problem solved, sorry' WHERE quo_message_id='c-q';
DELETE FROM batch;
SET LOCAL ROLE service_role;
INSERT INTO batch SELECT public.claim_job_start_checks();
SELECT pg_temp.finish('JR-Q','{"decision":"checked","reason":"Done","completed_quote":"Quinn job completed","blocked":false}');
RESET ROLE;
SELECT pg_temp.check_result('Trial: completed recorded, lead not moved',
  (SELECT decision='completed' AND NOT applied AND status='job_in_progress' AND status_source IS NULL FROM pg_temp.outcome('JR-Q')));

SELECT name,result FROM checks;
ROLLBACK;
