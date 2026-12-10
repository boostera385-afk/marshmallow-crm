-- WRITE-BASED, ISOLATED ONLY. Never run against the shared production project.
-- Covers 20261231002500 (AI approvers, manager request 2026-12-10):
--   * by default only Admins get the AI alerts (Job in Progress suggestion,
--     Payment Pending approval); Processors and CS do not;
--   * applying the migration closed the AI alerts already sent to Processors;
--   * only an approver may accept; a Processor and CS are refused (42501);
--   * Admin chooses approvers (audited); a non-Admin cannot; CS / unknown users
--     cannot be chosen; open alerts of people taken off the list close;
--   * an approver who loses the role stops approving; an empty list = Admins;
--   * nothing moves automatically, manual status changes are not touched.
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

-- Users: 1 Admin A, 2 Admin B, 3 Processor, 4 CS, 5 Processor (later loses role).
INSERT INTO auth.users(id,email) SELECT ('17200000-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid,'appr-'||n||'@example.invalid' FROM generate_series(1,5) n;
INSERT INTO public.profiles(id,full_name) SELECT id,'Approver '||right(id::text,1) FROM auth.users WHERE id::text LIKE '17200000-%';
INSERT INTO public.user_roles(user_id,role) VALUES
 ('17200000-0000-4000-8000-000000000001','admin'),('17200000-0000-4000-8000-000000000002','admin'),
 ('17200000-0000-4000-8000-000000000003','processor'),('17200000-0000-4000-8000-000000000004','customer_service'),
 ('17200000-0000-4000-8000-000000000005','processor');

-- Every Admin and Processor (earlier harnesses' users too) is one of these.
CREATE FUNCTION pg_temp.admins() RETURNS uuid[] LANGUAGE sql AS $$ SELECT marshmallow_private.users_with_roles(ARRAY['admin']) $$;

-- Before the fix, a Processor already had an open AI alert: the migration (applied
-- before this harness, re-applied here) closes it. A Processor's other alerts stay.
INSERT INTO public.leads(id,job_id,customer_name,customer_phone,status,tech_name,tech_number,scheduled_date,scheduled_time_start,scheduled_time_end,customer_schedule_requirements,created_at)
SELECT v.id::uuid,v.job,v.name,v.phone,v.status,'Synthetic tech','(555) 072-0001',(now() AT TIME ZONE 'America/New_York')::date-1,
  time '09:00',time '11:00','Agreed window',now()-interval '6 days'
FROM (VALUES
 ('17200000-0000-4000-8000-0000000000a1','AP-A','Ann Synthetic','(555) 072-0002','scheduled'),
 ('17200000-0000-4000-8000-0000000000b1','AP-B','Ben Synthetic','(555) 072-0012','job_in_progress'),
 ('17200000-0000-4000-8000-0000000000c1','AP-C','Cat Synthetic','(555) 072-0022','scheduled')) v(id,job,name,phone,status);
INSERT INTO public.notifications(user_id,title,message,lead_id,read,kind) VALUES
 ('17200000-0000-4000-8000-000000000003','[AI] Approval: Payment Pending','old','17200000-0000-4000-8000-0000000000b1',false,'ai_payment_suggestion'),
 ('17200000-0000-4000-8000-000000000003','[Alert] Urgent Job','other','17200000-0000-4000-8000-0000000000b1',false,'urgent_job'),
 ('17200000-0000-4000-8000-000000000001','[AI] Approval: Payment Pending','old','17200000-0000-4000-8000-0000000000b1',false,'ai_payment_suggestion');
SELECT marshmallow_private.close_ai_job_alerts_of_non_approvers();
SELECT pg_temp.check_result('Existing AI alerts of Processors are closed; Admins keep theirs; other alerts untouched',
  (SELECT read AND resolved_at IS NOT NULL FROM public.notifications WHERE user_id='17200000-0000-4000-8000-000000000003' AND kind='ai_payment_suggestion')
  AND (SELECT NOT read FROM public.notifications WHERE user_id='17200000-0000-4000-8000-000000000003' AND kind='urgent_job')
  AND (SELECT NOT read FROM public.notifications WHERE user_id='17200000-0000-4000-8000-000000000001' AND kind='ai_payment_suggestion'));
DELETE FROM public.notifications WHERE lead_id='17200000-0000-4000-8000-0000000000b1';

SELECT pg_temp.check_result('Default (no approvers chosen): AI approvers are exactly the Admins',
  (SELECT approver_ids='{}' FROM marshmallow_private.job_start_config)
  AND marshmallow_private.ai_job_approvers() @> pg_temp.admins() AND pg_temp.admins() @> marshmallow_private.ai_job_approvers());

-- Quo chats: customer of AP-A confirms, technician says AP-B and AP-C completed.
INSERT INTO public.quo_conversations(id,customer_number,number_id,last_message_time) VALUES
 ('17200000-0000-4000-8000-000000000101','+15550720001','17200000-0000-4000-8000-000000000999',now()-interval '1 hour'),
 ('17200000-0000-4000-8000-000000000102','+15550720002','17200000-0000-4000-8000-000000000999',now()-interval '1 hour');
INSERT INTO public.quo_messages(id,conversation_id,quo_message_id,sender,direction,text,message_time) VALUES
 (gen_random_uuid(),'17200000-0000-4000-8000-000000000102','ap-a','customer','inbound','Yes he came, he is working now',now()-interval '1 hour'),
 (gen_random_uuid(),'17200000-0000-4000-8000-000000000101','ap-b','customer','inbound','Ben job done',now()-interval '1 hour'),
 (gen_random_uuid(),'17200000-0000-4000-8000-000000000101','ap-c','customer','inbound','Cat job done',now()-interval '1 hour');

CREATE TEMP TABLE batch(value jsonb);
GRANT ALL ON batch TO service_role;
CREATE FUNCTION pg_temp.finish(job text, result jsonb) RETURNS boolean LANGUAGE sql AS $$
  SELECT public.finish_job_start_check(jsonb_build_object('lead_id',r->>'lead_id','lease',r->>'lease','generation',(r->>'generation')::int,
    'config_changed_at',b.value->>'config_changed_at','result',result))
  FROM batch b, jsonb_array_elements(b.value->'rows') r WHERE r->>'job_id'=job;
$$;
GRANT EXECUTE ON FUNCTION pg_temp.finish(text,jsonb) TO service_role;
CREATE FUNCTION pg_temp.recipients(job text, k text) RETURNS uuid[] LANGUAGE sql AS $$
  SELECT coalesce(array_agg(n.user_id ORDER BY n.user_id),'{}') FROM public.notifications n JOIN public.leads l ON l.id=n.lead_id
  WHERE l.job_id=job AND n.kind=k AND NOT n.read AND n.resolved_at IS NULL;
$$;

-- Anything else in the queue waits, so the batch holds our three jobs.
UPDATE marshmallow_private.job_start_queue SET available_at=now()+interval '1 day' WHERE lead_id NOT IN
  ('17200000-0000-4000-8000-0000000000a1','17200000-0000-4000-8000-0000000000b1','17200000-0000-4000-8000-0000000000c1');
SET LOCAL ROLE service_role;
INSERT INTO batch SELECT public.claim_job_start_checks();
INSERT INTO batch SELECT public.claim_job_start_checks();
SELECT pg_temp.check_result('Checks finish',
  pg_temp.finish('AP-A','{"decision":"checked","reason":"r","customer_quote":"Yes he came, he is working now","blocked":false}')
  AND pg_temp.finish('AP-B','{"decision":"checked","reason":"r","completed_quote":"Ben job done","blocked":false}'));
RESET ROLE;

SELECT pg_temp.check_result('Job in Progress suggestion goes to the Admins only (not Processors, not CS)',
  pg_temp.recipients('AP-A','ai_job_suggestion') @> ARRAY['17200000-0000-4000-8000-000000000001','17200000-0000-4000-8000-000000000002']::uuid[]
  AND NOT pg_temp.recipients('AP-A','ai_job_suggestion') && marshmallow_private.users_with_roles(ARRAY['processor','customer_service','cs_admin']));
SELECT pg_temp.check_result('Payment Pending approval goes to the Admins only',
  pg_temp.recipients('AP-B','ai_payment_suggestion') @> ARRAY['17200000-0000-4000-8000-000000000001','17200000-0000-4000-8000-000000000002']::uuid[]
  AND NOT pg_temp.recipients('AP-B','ai_payment_suggestion') && marshmallow_private.users_with_roles(ARRAY['processor','customer_service','cs_admin']));
SELECT pg_temp.check_result('Trial: nothing moved automatically',
  (SELECT bool_and(status_source IS NULL) FROM public.leads WHERE job_id IN ('AP-A','AP-B'))
  AND (SELECT status FROM public.leads WHERE job_id='AP-A')='scheduled' AND (SELECT status FROM public.leads WHERE job_id='AP-B')='job_in_progress');

-- Status: what each role is told.
SELECT set_config('request.jwt.claim.sub','17200000-0000-4000-8000-000000000003',true);
SET LOCAL ROLE authenticated;
SELECT pg_temp.check_result('Processor: status says cannot approve and gives no approver choices',
  (SELECT (s->>'can_approve')::boolean=false AND s->'approver_options'='null'::jsonb AND (s->>'approvers_default')::boolean
    FROM (SELECT public.job_start_monitor('{"action":"status"}') s) x));
SELECT pg_temp.check_error('Processor cannot accept an AI suggestion',
  $q$SELECT public.job_start_monitor('{"action":"accept","leadId":"17200000-0000-4000-8000-0000000000a1","to":"job_in_progress"}')$q$,'42501');
SELECT pg_temp.check_error('Processor cannot accept a Payment Pending approval',
  $q$SELECT public.job_start_monitor('{"action":"accept","leadId":"17200000-0000-4000-8000-0000000000b1","to":"payment_pending"}')$q$,'42501');
SELECT pg_temp.check_error('Processor cannot choose approvers',
  $q$SELECT public.job_start_monitor('{"action":"approvers","approverIds":["17200000-0000-4000-8000-000000000003"],"reason":"let me approve"}')$q$,'42501');
RESET ROLE;
SELECT set_config('request.jwt.claim.sub','17200000-0000-4000-8000-000000000004',true);
SET LOCAL ROLE authenticated;
SELECT pg_temp.check_error('CS cannot accept',
  $q$SELECT public.job_start_monitor('{"action":"accept","leadId":"17200000-0000-4000-8000-0000000000a1"}')$q$,'42501');
RESET ROLE;
SELECT pg_temp.check_result('Refused accepts changed nothing',
  (SELECT status FROM public.leads WHERE job_id='AP-A')='scheduled' AND (SELECT status FROM public.leads WHERE job_id='AP-B')='job_in_progress'
  AND NOT EXISTS(SELECT 1 FROM marshmallow_private.job_start_queue WHERE lead_id IN ('17200000-0000-4000-8000-0000000000a1','17200000-0000-4000-8000-0000000000b1') AND result ? 'accepted_by'));

-- Admin A chooses Admin A only.
SELECT set_config('request.jwt.claim.sub','17200000-0000-4000-8000-000000000001',true);
SET LOCAL ROLE authenticated;
SELECT pg_temp.check_result('Admin: status says can approve and lists Admins and Processors to choose (no CS)',
  (SELECT (s->>'can_approve')::boolean AND jsonb_typeof(s->'approver_options')='array'
     AND EXISTS(SELECT 1 FROM jsonb_array_elements(s->'approver_options') o WHERE o->>'id'='17200000-0000-4000-8000-000000000003' AND o->>'role'='processor')
     AND NOT EXISTS(SELECT 1 FROM jsonb_array_elements(s->'approver_options') o WHERE o->>'id'='17200000-0000-4000-8000-000000000004')
   FROM (SELECT public.job_start_monitor('{"action":"status"}') s) x));
SELECT pg_temp.check_error('A reason is required',
  $q$SELECT public.job_start_monitor('{"action":"approvers","approverIds":["17200000-0000-4000-8000-000000000001"],"reason":"short"}')$q$,'22023');
SELECT pg_temp.check_error('CS cannot be chosen',
  $q$SELECT public.job_start_monitor('{"action":"approvers","approverIds":["17200000-0000-4000-8000-000000000004"],"reason":"manager request 2026-12-10"}')$q$,'22023');
SELECT pg_temp.check_error('Bad ids are refused',
  $q$SELECT public.job_start_monitor('{"action":"approvers","approverIds":["not-a-uuid"],"reason":"manager request 2026-12-10"}')$q$,'22023');
SELECT pg_temp.check_result('Admin saves approvers: Admin A only',
  (public.job_start_monitor('{"action":"approvers","approverIds":["17200000-0000-4000-8000-000000000001"],"reason":"manager request 2026-12-10"}')->>'saved')='true');
RESET ROLE;
SELECT pg_temp.check_result('Saved, audited, and Admin B''s open AI alerts closed',
  marshmallow_private.ai_job_approvers()=ARRAY['17200000-0000-4000-8000-000000000001']::uuid[]
  AND EXISTS(SELECT 1 FROM public.activity_logs WHERE action='job_start_monitor_approvers' AND user_id='17200000-0000-4000-8000-000000000001'
    AND details LIKE 'AI approvers: Approver 1. manager request 2026-12-10')
  AND pg_temp.recipients('AP-A','ai_job_suggestion')=ARRAY['17200000-0000-4000-8000-000000000001']::uuid[]
  AND pg_temp.recipients('AP-B','ai_payment_suggestion')=ARRAY['17200000-0000-4000-8000-000000000001']::uuid[]);

-- A result finished after the change (claimed before it: saving approvers does
-- not cancel checks in flight) goes to Admin A only.
SET LOCAL ROLE service_role;
SELECT pg_temp.finish('AP-C','{"decision":"checked","reason":"r","completed_quote":"Cat job done","blocked":false}');
RESET ROLE;
SELECT pg_temp.check_result('New approval goes to the chosen approver only',
  pg_temp.recipients('AP-C','ai_payment_suggestion')=ARRAY['17200000-0000-4000-8000-000000000001']::uuid[]);

SELECT set_config('request.jwt.claim.sub','17200000-0000-4000-8000-000000000002',true);
SET LOCAL ROLE authenticated;
SELECT pg_temp.check_error('Admin B (not chosen) cannot accept',
  $q$SELECT public.job_start_monitor('{"action":"accept","leadId":"17200000-0000-4000-8000-0000000000b1","to":"payment_pending"}')$q$,'42501');
RESET ROLE;
SELECT set_config('request.jwt.claim.sub','17200000-0000-4000-8000-000000000001',true);
SET LOCAL ROLE authenticated;
SELECT pg_temp.check_result('The approver accepts Payment Pending',
  (public.job_start_monitor('{"action":"accept","leadId":"17200000-0000-4000-8000-0000000000b1","to":"payment_pending"}')->>'status')='payment_pending');
SELECT pg_temp.check_result('The approver accepts Job in Progress',
  (public.job_start_monitor('{"action":"accept","leadId":"17200000-0000-4000-8000-0000000000a1","to":"job_in_progress"}')->>'status')='job_in_progress');
-- Choose Processor 5 as well, then 5 loses the role.
SELECT pg_temp.check_result('Admin adds a Processor as approver',
  (public.job_start_monitor('{"action":"approvers","approverIds":["17200000-0000-4000-8000-000000000001","17200000-0000-4000-8000-000000000005"],"reason":"add a backup approver"}')->>'saved')='true');
RESET ROLE;
SELECT pg_temp.check_result('Accepted moves are the approver''s: no AI marker, schedule unchanged',
  (SELECT bool_and(status_source IS NULL AND last_edited_by='17200000-0000-4000-8000-000000000001' AND scheduled_time_start='09:00'
     AND customer_schedule_requirements='Agreed window') FROM public.leads WHERE job_id IN ('AP-A','AP-B')));
DELETE FROM public.user_roles WHERE user_id='17200000-0000-4000-8000-000000000005';
SELECT pg_temp.check_result('A chosen approver who loses the role stops approving',
  marshmallow_private.ai_job_approvers()=ARRAY['17200000-0000-4000-8000-000000000001']::uuid[]);

-- Back to the default.
SELECT set_config('request.jwt.claim.sub','17200000-0000-4000-8000-000000000002',true);
SET LOCAL ROLE authenticated;
SELECT pg_temp.check_result('Admin clears the list (default: all Admins)',
  (public.job_start_monitor('{"action":"approvers","approverIds":[],"reason":"back to all Admins"}')->>'saved')='true');
RESET ROLE;
SELECT pg_temp.check_result('Empty list: approvers are every Admin again, logged as the default',
  marshmallow_private.ai_job_approvers() @> pg_temp.admins() AND pg_temp.admins() @> marshmallow_private.ai_job_approvers()
  AND EXISTS(SELECT 1 FROM public.activity_logs WHERE action='job_start_monitor_approvers' AND details LIKE '%(default: all Admins). back to all Admins'));
SELECT pg_temp.check_result('Mode unchanged (Trial) and no lead moved to Paid',
  (SELECT mode='trial' FROM marshmallow_private.job_start_config)
  AND NOT EXISTS(SELECT 1 FROM public.leads WHERE job_id LIKE 'AP-%' AND status IN ('paid','partial_paid')));

SELECT name,result FROM checks ORDER BY name;
ROLLBACK;
