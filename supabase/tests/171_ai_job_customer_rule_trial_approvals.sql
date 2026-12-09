-- WRITE-BASED, ISOLATED ONLY. Never run against the shared production project.
-- Covers 20261231002200 (Trial) + 20261231002300 (customer rule fix, Trial approvals):
--   * the 2026-12-09 review's wrong moves: bare "Ok" / "Ok thx" / "Okay, great!"
--     acknowledgements and words from the day before the appointment never count
--     as the customer confirming the technician contacted them;
--   * Trial: a real customer confirmation -> approval alert (Job in Progress); the
--     technician saying completed -> approval alert (Payment Pending), sent once,
--     approved by Processor (no AI marker, logged), refused for CS, refused when
--     the target the pop-up showed is stale; alerts close themselves;
--   * nothing moves automatically in Trial.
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
GRANT EXECUTE ON FUNCTION pg_temp.check_error(text,text,text) TO authenticated,service_role;

SELECT pg_temp.check_result('Trial migration: mode is Trial and audited',
  (SELECT mode='trial' FROM marshmallow_private.job_start_config)
  AND EXISTS(SELECT 1 FROM public.activity_logs WHERE action='job_start_monitor_configure' AND details LIKE 'Mode trial: accuracy review 2026-12-09%'));

-- Acknowledgement-only wording (defence in depth; the AI step has the same rule).
SELECT pg_temp.check_result('Acknowledgements only: Ok / Ok thx / Okay, great! / Thanks / Sure / Will do / emoji',
  marshmallow_private.job_start_acknowledgement_only('Ok') AND marshmallow_private.job_start_acknowledgement_only('Ok thx ')
  AND marshmallow_private.job_start_acknowledgement_only('Okay, great!') AND marshmallow_private.job_start_acknowledgement_only('Ok.')
  AND marshmallow_private.job_start_acknowledgement_only('Thank you!') AND marshmallow_private.job_start_acknowledgement_only('sure, will do')
  AND marshmallow_private.job_start_acknowledgement_only('👍') AND marshmallow_private.job_start_acknowledgement_only('Sounds good, thanks'));
SELECT pg_temp.check_result('Real confirmations are not acknowledgements',
  NOT marshmallow_private.job_start_acknowledgement_only('Yes he is there')
  AND NOT marshmallow_private.job_start_acknowledgement_only('Yes. Thanks. They are working.')
  AND NOT marshmallow_private.job_start_acknowledgement_only('Yes')
  AND NOT marshmallow_private.job_start_acknowledgement_only('Ok he just called me'));

-- 1 admin, 2 processor, 3 CS.
INSERT INTO auth.users(id,email) SELECT ('17100000-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid,'trial-'||n||'@example.invalid' FROM generate_series(1,3) n;
INSERT INTO public.profiles(id,full_name) SELECT id,'Synthetic '||right(id::text,1) FROM auth.users WHERE id::text LIKE '17100000-%';
INSERT INTO public.user_roles(user_id,role) VALUES
 ('17100000-0000-4000-8000-000000000001','admin'),('17100000-0000-4000-8000-000000000002','processor'),
 ('17100000-0000-4000-8000-000000000003','customer_service');

-- A: "Ok thx" to our "my guy will be there today". B: "Okay, great!". C: a real
-- confirmation. D: a real confirmation but from the day before the appointment.
-- E: Job in Progress, technician says completed. F: Scheduled, technician says
-- completed. All appointments were yesterday 09:00 (New York).
INSERT INTO public.leads(id,job_id,customer_name,customer_phone,status,tech_name,tech_number,scheduled_date,scheduled_time_start,scheduled_time_end,customer_schedule_requirements,created_at)
SELECT v.id::uuid,v.job,v.name,v.phone,v.status,'Synthetic tech','(555) 071-0001',(now() AT TIME ZONE 'America/New_York')::date-1,
  time '09:00',time '11:00','Agreed window',now()-interval '6 days'
FROM (VALUES
 ('17100000-0000-4000-8000-0000000000a1','TR-A','Ava Synthetic','(555) 071-0002','scheduled'),
 ('17100000-0000-4000-8000-0000000000b1','TR-B','Bo Synthetic','(555) 071-0012','scheduled'),
 ('17100000-0000-4000-8000-0000000000c1','TR-C','Cy Synthetic','(555) 071-0022','scheduled'),
 ('17100000-0000-4000-8000-0000000000d1','TR-D','Di Synthetic','(555) 071-0032','scheduled'),
 ('17100000-0000-4000-8000-0000000000e1','TR-E','Ed Synthetic','(555) 071-0042','job_in_progress'),
 ('17100000-0000-4000-8000-0000000000f1','TR-F','Flo Synthetic','(555) 071-0052','scheduled')) v(id,job,name,phone,status);
INSERT INTO public.quo_conversations(id,customer_number,number_id,last_message_time) VALUES
 ('17100000-0000-4000-8000-000000000101','+15550710001','17100000-0000-4000-8000-000000000999',now()-interval '1 hour'),
 ('17100000-0000-4000-8000-000000000102','+15550710002','17100000-0000-4000-8000-000000000999',now()-interval '1 hour'),
 ('17100000-0000-4000-8000-000000000112','+15550710012','17100000-0000-4000-8000-000000000999',now()-interval '1 hour'),
 ('17100000-0000-4000-8000-000000000122','+15550710022','17100000-0000-4000-8000-000000000999',now()-interval '1 hour'),
 ('17100000-0000-4000-8000-000000000132','+15550710032','17100000-0000-4000-8000-000000000999',now()-interval '1 hour');
INSERT INTO public.quo_messages(id,conversation_id,quo_message_id,sender,direction,text,message_time) VALUES
 (gen_random_uuid(),'17100000-0000-4000-8000-000000000102','a-our','agent','outgoing','My guy will be there today between 9 to 11 am and will call you',now()-interval '3 hours'),
 (gen_random_uuid(),'17100000-0000-4000-8000-000000000102','a-ok','customer','inbound','Ok thx',now()-interval '2 hours'),
 (gen_random_uuid(),'17100000-0000-4000-8000-000000000112','b-ok','customer','inbound','Okay, great!',now()-interval '2 hours'),
 (gen_random_uuid(),'17100000-0000-4000-8000-000000000122','c-yes','customer','inbound','Yes he came, he is working now',now()-interval '1 hour'),
 (gen_random_uuid(),'17100000-0000-4000-8000-000000000132','d-old','customer','inbound','He called me, all good',
   (((now() AT TIME ZONE 'America/New_York')::date-2)+time '12:00') AT TIME ZONE 'America/New_York'),
 (gen_random_uuid(),'17100000-0000-4000-8000-000000000101','t-e','customer','inbound','Ed job done',now()-interval '1 hour'),
 (gen_random_uuid(),'17100000-0000-4000-8000-000000000101','t-f','customer','inbound','Finished Flo job, all good',now()-interval '1 hour');

CREATE TEMP TABLE batch(value jsonb);
GRANT ALL ON batch TO service_role;
SET LOCAL ROLE service_role;
INSERT INTO batch SELECT public.claim_job_start_checks();
INSERT INTO batch SELECT public.claim_job_start_checks();
RESET ROLE;
CREATE FUNCTION pg_temp.finish(job text, result jsonb) RETURNS boolean LANGUAGE sql AS $$
  SELECT public.finish_job_start_check(jsonb_build_object('lead_id',r->>'lead_id','lease',r->>'lease','generation',(r->>'generation')::int,
    'config_changed_at',b.value->>'config_changed_at','result',result))
  FROM batch b, jsonb_array_elements(b.value->'rows') r WHERE r->>'job_id'=job;
$$;
GRANT EXECUTE ON FUNCTION pg_temp.finish(text,jsonb) TO service_role;
CREATE FUNCTION pg_temp.outcome(job text) RETURNS TABLE(decision text,applied boolean,status text,status_source text) LANGUAGE sql AS $$
  SELECT q.result->>'decision',(q.result->>'applied')::boolean,l.status::text,l.status_source::text
  FROM marshmallow_private.job_start_queue q JOIN public.leads l ON l.id=q.lead_id WHERE l.job_id=job;
$$;
CREATE FUNCTION pg_temp.alerts(job text, k text) RETURNS integer LANGUAGE sql AS $$
  SELECT count(*)::int FROM public.notifications n JOIN public.leads l ON l.id=n.lead_id WHERE l.job_id=job AND n.kind=k AND NOT n.read AND n.resolved_at IS NULL;
$$;

SET LOCAL ROLE service_role;
SELECT pg_temp.check_result('All six finish',
  pg_temp.finish('TR-A','{"decision":"checked","reason":"r","customer_quote":"Ok thx","blocked":false}')
  AND pg_temp.finish('TR-B','{"decision":"checked","reason":"r","customer_quote":"Okay, great!","blocked":false}')
  AND pg_temp.finish('TR-C','{"decision":"checked","reason":"r","customer_quote":"Yes he came, he is working now","blocked":false}')
  AND pg_temp.finish('TR-D','{"decision":"checked","reason":"r","customer_quote":"He called me, all good","blocked":false}')
  AND pg_temp.finish('TR-E','{"decision":"checked","reason":"r","completed_quote":"Ed job done","blocked":false}')
  AND pg_temp.finish('TR-F','{"decision":"checked","reason":"r","completed_quote":"Finished Flo job, all good","blocked":false}'));
RESET ROLE;

SELECT pg_temp.check_result('"Ok thx" to our own scheduling message is not a confirmation (LD-2ULFEK case)',
  (SELECT decision='not_yet' AND NOT applied AND status='scheduled' FROM pg_temp.outcome('TR-A')) AND pg_temp.alerts('TR-A','ai_job_suggestion')=0);
SELECT pg_temp.check_result('"Okay, great!" is not a confirmation (LD-GNB96B case)',
  (SELECT decision='not_yet' AND status='scheduled' FROM pg_temp.outcome('TR-B')) AND pg_temp.alerts('TR-B','ai_job_suggestion')=0);
SELECT pg_temp.check_result('Words from the day before the appointment are not a confirmation',
  (SELECT decision='not_yet' AND status='scheduled' FROM pg_temp.outcome('TR-D')));
SELECT pg_temp.check_result('Trial: a real customer confirmation is not moved but goes to Admin and Processor for approval',
  (SELECT decision='confirmed' AND NOT applied AND status='scheduled' AND status_source IS NULL FROM pg_temp.outcome('TR-C'))
  AND pg_temp.alerts('TR-C','ai_job_suggestion')=2);
SELECT pg_temp.check_result('Trial: technician says completed is not moved (Job in Progress and Scheduled)',
  (SELECT decision='completed' AND NOT applied AND status='job_in_progress' AND status_source IS NULL FROM pg_temp.outcome('TR-E'))
  AND (SELECT decision='completed' AND NOT applied AND status='scheduled' FROM pg_temp.outcome('TR-F')));
SELECT pg_temp.check_result('Trial: Payment Pending approval alert for Admin and Processor only, quoting the technician',
  (SELECT count(*)=2 AND bool_and(title='[AI] Approval: Payment Pending' AND message LIKE '%Technician said: "Ed job done"%')
     AND NOT bool_or(user_id='17100000-0000-4000-8000-000000000003')
   FROM public.notifications WHERE lead_id='17100000-0000-4000-8000-0000000000e1' AND kind='ai_payment_suggestion'));
SELECT pg_temp.check_result('Trial: no AI Payment Pending "moved" alert and no AI marker anywhere',
  NOT EXISTS(SELECT 1 FROM public.notifications n JOIN public.leads l ON l.id=n.lead_id WHERE l.job_id LIKE 'TR-%' AND n.kind='ai_payment_pending')
  AND NOT EXISTS(SELECT 1 FROM public.leads WHERE job_id LIKE 'TR-%' AND status_source='ai'));

-- Same result again: not re-sent.
UPDATE marshmallow_private.job_start_queue SET generation=generation+1,state='pending',available_at=now(),attempts=0,lease=NULL,lease_until=NULL
  WHERE lead_id='17100000-0000-4000-8000-0000000000e1';
DELETE FROM batch;
SET LOCAL ROLE service_role;
INSERT INTO batch SELECT public.claim_job_start_checks();
SELECT pg_temp.finish('TR-E','{"decision":"checked","reason":"r","completed_quote":"Ed job done","blocked":false}');
RESET ROLE;
SELECT pg_temp.check_result('Same completed result again: approval not re-sent',
  (SELECT count(*)=2 FROM public.notifications WHERE lead_id='17100000-0000-4000-8000-0000000000e1' AND kind='ai_payment_suggestion'));

-- Approvals.
SELECT set_config('request.jwt.claim.sub','17100000-0000-4000-8000-000000000003',true);
SET LOCAL ROLE authenticated;
SELECT pg_temp.check_error('CS cannot approve Payment Pending',$q$SELECT public.job_start_monitor('{"action":"accept","leadId":"17100000-0000-4000-8000-0000000000e1","to":"payment_pending"}')$q$,'42501');
RESET ROLE;
SELECT set_config('request.jwt.claim.sub','17100000-0000-4000-8000-000000000002',true);
SET LOCAL ROLE authenticated;
SELECT pg_temp.check_error('A stale pop-up target is refused (shows Job in Progress, server says Payment Pending)',
  $q$SELECT public.job_start_monitor('{"action":"accept","leadId":"17100000-0000-4000-8000-0000000000e1","to":"job_in_progress"}')$q$,'PT409');
SELECT pg_temp.check_error('A rejected "Ok thx" cannot be approved',
  $q$SELECT public.job_start_monitor('{"action":"accept","leadId":"17100000-0000-4000-8000-0000000000a1"}')$q$,'PT409');
SELECT pg_temp.check_result('Processor approves Payment Pending from Job in Progress',
  (public.job_start_monitor('{"action":"accept","leadId":"17100000-0000-4000-8000-0000000000e1","to":"payment_pending"}')->>'status')='payment_pending');
SELECT pg_temp.check_result('Processor approves Payment Pending from Scheduled (panel, no target)',
  (public.job_start_monitor('{"action":"accept","leadId":"17100000-0000-4000-8000-0000000000f1"}')->>'status')='payment_pending');
SELECT pg_temp.check_result('Processor approves the customer confirmation: Job in Progress',
  (public.job_start_monitor('{"action":"accept","leadId":"17100000-0000-4000-8000-0000000000c1","to":"job_in_progress"}')->>'status')='job_in_progress');
SELECT pg_temp.check_error('Approving twice is refused',
  $q$SELECT public.job_start_monitor('{"action":"accept","leadId":"17100000-0000-4000-8000-0000000000e1"}')$q$,'PT409');
RESET ROLE;

SELECT pg_temp.check_result('Approved moves are the person''s: no AI marker, person recorded, schedule unchanged',
  (SELECT bool_and(status_source IS NULL AND last_edited_by='17100000-0000-4000-8000-000000000002' AND scheduled_time_start='09:00'
     AND customer_schedule_requirements='Agreed window') FROM public.leads WHERE job_id IN ('TR-C','TR-E','TR-F'))
  AND (SELECT status FROM public.leads WHERE job_id='TR-E')='payment_pending' AND (SELECT status FROM public.leads WHERE job_id='TR-C')='job_in_progress');
SELECT pg_temp.check_result('Approval is logged with from -> to',
  EXISTS(SELECT 1 FROM public.activity_logs WHERE target_id='17100000-0000-4000-8000-0000000000e1' AND user_id='17100000-0000-4000-8000-000000000002'
    AND details LIKE '%"status_from": "job_in_progress"%' AND details LIKE '%"status_to": "payment_pending"%' AND details LIKE '%accepted the AI suggestion: TR-E to Payment Pending.%'));
SELECT pg_temp.check_result('Approved: the approval alerts closed for everyone',
  pg_temp.alerts('TR-E','ai_payment_suggestion')=0 AND pg_temp.alerts('TR-F','ai_payment_suggestion')=0 AND pg_temp.alerts('TR-C','ai_job_suggestion')=0);
SELECT pg_temp.check_result('No lead was moved to Paid, and the rejected ones stayed Scheduled',
  NOT EXISTS(SELECT 1 FROM public.leads WHERE job_id LIKE 'TR-%' AND status IN ('paid','partial_paid'))
  AND (SELECT bool_and(status='scheduled') FROM public.leads WHERE job_id IN ('TR-A','TR-B','TR-D')));

SELECT name,result FROM checks ORDER BY name;
ROLLBACK;
