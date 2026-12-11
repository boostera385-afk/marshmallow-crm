-- WRITE-BASED, ISOLATED ONLY. Never run against the shared production project.
-- Covers 20261231002800 (trial review 2026-12-11):
--   * every finished check is logged (unavailable too) with claims, rejected
--     claims, rules version and model; the queue result points at its log row;
--   * the office's details message for this customer reaches the worker even past
--     the last 80 events; phones are in the claim for job matching;
--   * one technician message cannot prove two jobs (shared quote refused);
--   * a completion AFTER a reported problem -> 'completed' + after_problem, never
--     applied automatically (not even in mode On), approval alert says so;
--   * a problem older than the day before the appointment is not a block;
--   * a technician problem from a part of his chat naming no job -> needs review;
--   * completion wording: plans/conditions veto only their sentence; "sent your
--     cut" counts; another company / coming back / almost never count;
--   * the next status change by a person judges the latest check; the AI's own
--     move does not; leaving Scheduled / In Progress marks the result superseded;
--   * reject (AI approvers only) labels the result wrong, closes alerts, audited;
--     accept records the review; scorecard is Admin only, read-only;
--   * mode On with per-rule automatic moves; Trial still moves nothing; the agreed
--     schedule is never written.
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

-- Users: 1 Admin, 2 Processor, 3 CS.
INSERT INTO auth.users(id,email) SELECT ('17300000-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid,'log-'||n||'@example.invalid' FROM generate_series(1,3) n;
INSERT INTO public.profiles(id,full_name) SELECT id,'Log user '||right(id::text,1) FROM auth.users WHERE id::text LIKE '17300000-%';
INSERT INTO public.user_roles(user_id,role) VALUES
 ('17300000-0000-4000-8000-000000000001','admin'),('17300000-0000-4000-8000-000000000002','processor'),
 ('17300000-0000-4000-8000-000000000003','customer_service');

-- 1. Completion wording (same cases as src/lib/job-start.test.ts) -----------------
SELECT pg_temp.check_result('Completion wording: done / sent your cut count; plans, conditions, another company, coming back do not',
  marshmallow_private.job_start_completed_wording('Job completed. They paid venmo if you have that')
  AND marshmallow_private.job_start_completed_wording('Project complete.'||chr(10)||'All went well and I''ve sent over your cut.')
  AND marshmallow_private.job_start_completed_wording('I''ve sent over your cut')
  AND marshmallow_private.job_start_completed_wording('Sent you our share')
  AND marshmallow_private.job_start_completed_wording('It''s done but they wrote a check')
  AND NOT marshmallow_private.job_start_completed_wording('I will send your cut tonight')
  AND NOT marshmallow_private.job_start_completed_wording('No, they said they already have it done by other company')
  AND NOT marshmallow_private.job_start_completed_wording('Done. Will come back tomorrow for the rest')
  AND NOT marshmallow_private.job_start_completed_wording('If it''s done let me know')
  AND NOT marshmallow_private.job_start_completed_wording('Done? Let me know')
  AND NOT marshmallow_private.job_start_completed_wording('Done when the parts come')
  AND NOT marshmallow_private.job_start_completed_wording('Almost done')
  AND NOT marshmallow_private.job_start_completed_wording(''));

-- 2. Verdicts ------------------------------------------------------------------------
SELECT pg_temp.check_result('Verdict: review first, then the next status change; not_yet that the office moved is missed',
  marshmallow_private.job_start_verdict('completed','scheduled',NULL,'payment_pending')='right'
  AND marshmallow_private.job_start_verdict('completed','scheduled',NULL,'cancelled')='wrong'
  AND marshmallow_private.job_start_verdict('completed','scheduled','rejected','payment_pending')='wrong'
  AND marshmallow_private.job_start_verdict('suggested','scheduled','accepted',NULL)='right'
  AND marshmallow_private.job_start_verdict('confirmed','scheduled',NULL,'scheduled')='wrong'
  AND marshmallow_private.job_start_verdict('blocked','scheduled',NULL,'cancelled')='right'
  AND marshmallow_private.job_start_verdict('blocked','scheduled',NULL,'paid')='wrong'
  AND marshmallow_private.job_start_verdict('not_yet','scheduled',NULL,'payment_pending')='missed'
  AND marshmallow_private.job_start_verdict('not_yet','job_in_progress',NULL,'cancelled')='right'
  AND marshmallow_private.job_start_verdict('not_yet','scheduled',NULL,NULL)='open'
  AND marshmallow_private.job_start_verdict('unavailable','scheduled',NULL,'paid')='not_scored');

-- 3. Jobs (one technician, synthetic), appointment yesterday 09:00 -----------------
INSERT INTO public.leads(id,job_id,customer_name,customer_phone,status,tech_name,tech_number,scheduled_date,scheduled_time_start,scheduled_time_end,customer_schedule_requirements,created_at)
SELECT v.id::uuid,v.job,v.name,v.phone,v.status,'Synthetic tech','(555) 073-0001',(now() AT TIME ZONE 'America/New_York')::date-1,
  time '09:00',time '11:00','Agreed window',now()-interval '6 days'
FROM (VALUES
 ('17300000-0000-4000-8000-0000000000a1','LG-A','Alfa Synthetic','(555) 073-0102','scheduled'),
 ('17300000-0000-4000-8000-0000000000b1','LG-B','Bravo Synthetic','(555) 073-0112','scheduled'),
 ('17300000-0000-4000-8000-0000000000c1','LG-C','Charlie Synthetic','(555) 073-0122','scheduled'),
 ('17300000-0000-4000-8000-0000000000d1','LG-D','Delta Synthetic','(555) 073-0132','job_in_progress'),
 ('17300000-0000-4000-8000-0000000000e1','LG-E','Echo Synthetic','(555) 073-0142','scheduled'),
 ('17300000-0000-4000-8000-0000000000f1','LG-F','Foxtrot Synthetic','(555) 073-0152','scheduled'),
 ('17300000-0000-4000-8000-0000000000a7','LG-G','Golf Synthetic','(555) 073-0162','scheduled')) v(id,job,name,phone,status);
INSERT INTO public.quo_conversations(id,customer_number,number_id,last_message_time)
SELECT ('17300000-0000-4000-8000-00000001'||n)::uuid,'+1555073'||n,'17300000-0000-4000-8000-000000000999',now()-interval '1 hour'
FROM unnest(ARRAY['0001','0102','0112','0122','0132','0142','0152','0162']) n;
-- Technician chat: the details message for LG-A, then 85 newer events, then the rest.
INSERT INTO public.quo_messages(id,conversation_id,quo_message_id,sender,direction,text,message_time) VALUES
 (gen_random_uuid(),'17300000-0000-4000-8000-000000010001','lg-details-a','agent','outgoing','*Customer # 7*'||chr(10)||'Customer name: Alfa Synthetic'||chr(10)||'Customer number: (555) 073-0102',now()-interval '5 days');
INSERT INTO public.quo_messages(id,conversation_id,quo_message_id,sender,direction,text,message_time)
SELECT gen_random_uuid(),'17300000-0000-4000-8000-000000010001','lg-filler-'||n,'agent','outgoing','Update '||n,now()-interval '4 days'+make_interval(mins=>n)
FROM generate_series(1,85) n;
INSERT INTO public.quo_messages(id,conversation_id,quo_message_id,sender,direction,text,message_time) VALUES
 (gen_random_uuid(),'17300000-0000-4000-8000-000000010001','lg-a-done','customer','inbound','Alfa all done',now()-interval '1 hour'),
 (gen_random_uuid(),'17300000-0000-4000-8000-000000010001','lg-bc-done','customer','inbound','Completed',now()-interval '50 minutes'),
 (gen_random_uuid(),'17300000-0000-4000-8000-000000010001','lg-d-done','customer','inbound','Delta finished',now()-interval '1 hour'),
 (gen_random_uuid(),'17300000-0000-4000-8000-000000010001','lg-f-crews','customer','inbound','I have crews but they are not always responsive',now()-interval '2 hours'),
 -- LG-D's customer: the problem came first (3 h ago), the completion after it.
 (gen_random_uuid(),'17300000-0000-4000-8000-000000010132','lg-d-problem','customer','inbound','He did not come yet',now()-interval '3 hours'),
 -- LG-E's customer cancelled 4 days ago (before the day before the appointment).
 (gen_random_uuid(),'17300000-0000-4000-8000-000000010142','lg-e-old','customer','inbound','Cancel please, found someone',now()-interval '4 days');

CREATE TEMP TABLE batch(value jsonb);
GRANT ALL ON batch TO service_role;
CREATE FUNCTION pg_temp.finish(job text, result jsonb) RETURNS boolean LANGUAGE sql AS $$
  SELECT public.finish_job_start_check(jsonb_build_object('lead_id',r->>'lead_id','lease',r->>'lease','generation',(r->>'generation')::int,
    'config_changed_at',b.value->>'config_changed_at','result',result))
  FROM batch b, jsonb_array_elements(b.value->'rows') r WHERE r->>'job_id'=job ORDER BY b.value->>'config_changed_at' DESC LIMIT 1;
$$;
GRANT EXECUTE ON FUNCTION pg_temp.finish(text,jsonb) TO service_role;
CREATE FUNCTION pg_temp.claimed(job text) RETURNS jsonb LANGUAGE sql AS $$
  SELECT r FROM batch b, jsonb_array_elements(b.value->'rows') r WHERE r->>'job_id'=job LIMIT 1;
$$;
CREATE FUNCTION pg_temp.q(job text) RETURNS jsonb LANGUAGE sql AS $$
  SELECT q.result FROM marshmallow_private.job_start_queue q JOIN public.leads l ON l.id=q.lead_id WHERE l.job_id=job;
$$;
CREATE FUNCTION pg_temp.lastlog(job text) RETURNS marshmallow_private.job_start_check_log LANGUAGE sql AS $$
  SELECT g FROM marshmallow_private.job_start_check_log g JOIN public.leads l ON l.id=g.lead_id WHERE l.job_id=job ORDER BY g.id DESC LIMIT 1;
$$;
CREATE FUNCTION pg_temp.open_alerts(job text, k text) RETURNS integer LANGUAGE sql AS $$
  SELECT count(*)::int FROM public.notifications n JOIN public.leads l ON l.id=n.lead_id WHERE l.job_id=job AND n.kind=k AND NOT n.read AND n.resolved_at IS NULL;
$$;

-- Round 1 (Trial): A, B, D, E, F. C and G wait.
UPDATE marshmallow_private.job_start_queue SET available_at=now()+interval '1 day'
  WHERE lead_id NOT IN (SELECT id FROM public.leads WHERE job_id IN ('LG-A','LG-B','LG-D','LG-E','LG-F'));
SELECT marshmallow_private.job_start_refresh_queue('America/New_York');
UPDATE marshmallow_private.job_start_queue SET available_at=now()+interval '1 day'
  WHERE lead_id IN (SELECT id FROM public.leads WHERE job_id IN ('LG-C','LG-G'));
SET LOCAL ROLE service_role;
INSERT INTO batch SELECT public.claim_job_start_checks();
RESET ROLE;
SELECT pg_temp.check_result('Claim carries the details message past the last 80 events, and phones for matching',
  pg_temp.claimed('LG-A')->'tech_details'->>'text' LIKE '%Customer # 7%'
  AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(pg_temp.claimed('LG-A')->'tech_messages') m WHERE m->>'text' LIKE '%Customer # 7%')
  AND pg_temp.claimed('LG-A')->>'customer_phone'='(555) 073-0102'
  AND EXISTS (SELECT 1 FROM jsonb_array_elements(pg_temp.claimed('LG-A')->'other_jobs') o WHERE o->>'job_id'='LG-B' AND o->>'customer_phone'='(555) 073-0112'));

SET LOCAL ROLE service_role;
SELECT pg_temp.check_result('Round 1 checks finish',
  pg_temp.finish('LG-A','{"decision":"checked","reason":"Done.","ai_note":"Tech says done.","completed_quote":"Alfa all done","blocked":false,
    "claims":{"tech_completed":true,"tech_confirms":false},"rejected":[],"rules_version":2,"model":"gpt-4o-mini"}')
  AND pg_temp.finish('LG-B','{"decision":"checked","reason":"Done.","completed_quote":"Completed","blocked":false,"rules_version":2}')
  AND pg_temp.finish('LG-D','{"decision":"checked","reason":"Done after a problem.","completed_quote":"Delta finished","blocked":true,"block_side":"customer","block_quote":"He did not come yet"}')
  AND pg_temp.finish('LG-E','{"decision":"checked","reason":"Customer cancelled.","blocked":true,"block_side":"customer","block_quote":"Cancel please, found someone"}')
  AND pg_temp.finish('LG-F','{"decision":"checked","reason":"Crews.","blocked":true,"block_side":"technician","block_about":"unknown","block_quote":"I have crews but they are not always responsive"}'));
RESET ROLE;

SELECT pg_temp.check_result('Each check is logged with its claims, rules version and model; the queue points at its log row',
  (SELECT decision='completed' AND claims->>'tech_completed'='true' AND rules_version=2 AND model='gpt-4o-mini' AND ai_note='Tech says done.'
     AND completed_quote='Alfa all done' AND completed_quote_at IS NOT NULL AND status_at_check='scheduled' AND mode='trial' AND NOT applied
   FROM pg_temp.lastlog('LG-A') g)
  AND (pg_temp.q('LG-A')->>'log_id')::bigint=(pg_temp.lastlog('LG-A')).id
  AND pg_temp.q('LG-A')->>'ai_note'='Tech says done.'
  AND (SELECT count(*) FROM marshmallow_private.job_start_check_log g JOIN public.leads l ON l.id=g.lead_id WHERE l.job_id LIKE 'LG-%')=5);
SELECT pg_temp.check_result('Trial: nothing moved; approval alert for the completion',
  (SELECT bool_and(status_source IS NULL) FROM public.leads WHERE job_id LIKE 'LG-%')
  AND (SELECT status FROM public.leads WHERE job_id='LG-A')='scheduled'
  AND pg_temp.open_alerts('LG-A','ai_payment_suggestion')>0);
SELECT pg_temp.check_result('A completion after the reported problem: completed + after_problem, alert says so',
  pg_temp.q('LG-D')->>'decision'='completed' AND (pg_temp.q('LG-D')->>'after_problem')::boolean
  AND pg_temp.q('LG-D')->>'block_quote'='He did not come yet'
  AND (SELECT bool_and(n.message LIKE '%A problem was reported before it.%') FROM public.notifications n JOIN public.leads l ON l.id=n.lead_id
       WHERE l.job_id='LG-D' AND n.kind='ai_payment_suggestion')
  AND (SELECT status FROM public.leads WHERE job_id='LG-D')='job_in_progress');
SELECT pg_temp.check_result('A problem from before the day before the appointment is not a block (needs review, nothing moves)',
  pg_temp.q('LG-E')->>'decision'='needs_review' AND pg_temp.q('LG-E')->>'block_quote' IS NULL
  AND pg_temp.q('LG-E')->>'reason' LIKE 'The problem the AI found was said before the day before the appointment.%'
  AND (SELECT status FROM public.leads WHERE job_id='LG-E')='scheduled');
SELECT pg_temp.check_result('Technician problem naming no job: needs review with a plain reason, nothing moves',
  pg_temp.q('LG-F')->>'decision'='needs_review' AND pg_temp.q('LG-F')->>'reason' LIKE '%does not name this job%'
  AND (SELECT status FROM public.leads WHERE job_id='LG-F')='scheduled');

-- Round 2: C cites the same technician message as B; G's AI is unavailable.
UPDATE marshmallow_private.job_start_queue SET available_at=now()-interval '1 minute'
  WHERE lead_id IN (SELECT id FROM public.leads WHERE job_id IN ('LG-C','LG-G'));
SET LOCAL ROLE service_role;
INSERT INTO batch SELECT public.claim_job_start_checks();
SELECT pg_temp.check_result('Round 2 checks finish',
  pg_temp.finish('LG-C','{"decision":"checked","reason":"Done.","completed_quote":"Completed","blocked":false}')
  AND pg_temp.finish('LG-G','{"decision":"unavailable","reason":"AI provider unavailable (HTTP 500). No status change.","rules_version":2}'));
RESET ROLE;
SELECT pg_temp.check_result('One technician message cannot prove two jobs: refused for the second, recorded why',
  pg_temp.q('LG-B')->>'decision'='completed' AND pg_temp.q('LG-C')->>'decision'='not_yet'
  AND (pg_temp.lastlog('LG-C')).rejected @> '[{"claim":"tech_completed","why":"shared_with_another_job"}]'::jsonb
  AND pg_temp.q('LG-C')->>'reason' LIKE 'Not counted: the technician''s message is the same one used for another job.%'
  AND pg_temp.open_alerts('LG-C','ai_payment_suggestion')=0);
SELECT pg_temp.check_result('An unavailable check is logged too and retried later',
  (pg_temp.lastlog('LG-G')).decision='unavailable'
  AND (SELECT q.state FROM marshmallow_private.job_start_queue q JOIN public.leads l ON l.id=q.lead_id WHERE l.job_id='LG-G')='pending');

-- 4. Review actions ---------------------------------------------------------------
SELECT set_config('request.jwt.claim.sub','17300000-0000-4000-8000-000000000002',true);
SET LOCAL ROLE authenticated;
SELECT pg_temp.check_error('Processor (not an AI approver) cannot mark a result wrong',
  $q$SELECT public.job_start_monitor('{"action":"reject","leadId":"17300000-0000-4000-8000-0000000000d1"}')$q$,'42501');
SELECT pg_temp.check_error('Processor cannot open the scorecard',
  $q$SELECT public.job_start_monitor('{"action":"scorecard"}')$q$,'42501');
RESET ROLE;
SELECT set_config('request.jwt.claim.sub','17300000-0000-4000-8000-000000000003',true);
SET LOCAL ROLE authenticated;
SELECT pg_temp.check_error('CS cannot mark a result wrong',
  $q$SELECT public.job_start_monitor('{"action":"reject","leadId":"17300000-0000-4000-8000-0000000000d1"}')$q$,'42501');
RESET ROLE;

SELECT set_config('request.jwt.claim.sub','17300000-0000-4000-8000-000000000001',true);
SET LOCAL ROLE authenticated;
SELECT pg_temp.check_error('A note over 500 characters is refused',
  format($q$SELECT public.job_start_monitor(jsonb_build_object('action','reject','leadId','17300000-0000-4000-8000-0000000000d1','note',%L))$q$, repeat('x',501)),'22023');
SELECT public.job_start_monitor('{"action":"reject","leadId":"17300000-0000-4000-8000-0000000000d1","note":"Customer says he never came"}');
SELECT public.job_start_monitor('{"action":"accept","leadId":"17300000-0000-4000-8000-0000000000a1","to":"payment_pending"}');
RESET ROLE;
SELECT pg_temp.check_result('Marking wrong: log review, queue mark, alerts closed, audited, lead unchanged',
  (SELECT review='rejected' AND review_note='Customer says he never came' AND reviewed_by='17300000-0000-4000-8000-000000000001' FROM pg_temp.lastlog('LG-D') g)
  AND pg_temp.q('LG-D') ? 'rejected_by' AND pg_temp.open_alerts('LG-D','ai_payment_suggestion')=0
  AND EXISTS (SELECT 1 FROM public.activity_logs WHERE action='job_start_monitor_reject' AND target_id='17300000-0000-4000-8000-0000000000d1')
  AND (SELECT status FROM public.leads WHERE job_id='LG-D')='job_in_progress');
SET LOCAL ROLE authenticated;
SELECT pg_temp.check_error('A result already marked wrong cannot be marked again',
  $q$SELECT public.job_start_monitor('{"action":"reject","leadId":"17300000-0000-4000-8000-0000000000d1"}')$q$,'PT409');
SELECT pg_temp.check_error('A result marked wrong cannot be accepted',
  $q$SELECT public.job_start_monitor('{"action":"accept","leadId":"17300000-0000-4000-8000-0000000000d1","to":"payment_pending"}')$q$,'PT409');
RESET ROLE;
SELECT pg_temp.check_result('Accepting records the review on the logged check; the move judges it right',
  (SELECT review='accepted' AND outcome_status='payment_pending' AND outcome_source='human'
     AND marshmallow_private.job_start_verdict(decision,status_at_check,review,outcome_status)='right' FROM pg_temp.lastlog('LG-A') g)
  AND (SELECT status FROM public.leads WHERE job_id='LG-A')='payment_pending'
  AND pg_temp.q('LG-A') ? 'superseded_at');

-- 5. The next status change by a person judges the latest check -------------------
-- The Processor cancels LG-E by hand (the status dropdown).
SELECT set_config('request.jwt.claim.sub','17300000-0000-4000-8000-000000000002',true);
SET LOCAL ROLE authenticated;
UPDATE public.leads SET status='cancelled' WHERE job_id='LG-E';
RESET ROLE;
SELECT pg_temp.check_result('A person''s status change is the outcome of the latest check; the result is marked superseded',
  (SELECT outcome_status='cancelled' AND outcome_source='human' FROM pg_temp.lastlog('LG-E') g)
  AND pg_temp.q('LG-E')->>'superseded_by_status'='cancelled');
UPDATE public.leads SET status='waiting_customer_response' WHERE job_id='LG-E';
SELECT pg_temp.check_result('Only the first change after a check judges it',
  (pg_temp.lastlog('LG-E')).outcome_status='cancelled');

-- 6. Scorecard (Admin, read-only) -----------------------------------------------------
SELECT set_config('request.jwt.claim.sub','17300000-0000-4000-8000-000000000001',true);
SET LOCAL ROLE authenticated;
CREATE TEMP TABLE card AS SELECT public.job_start_monitor('{"action":"scorecard","days":14}') AS v;
RESET ROLE;
SELECT pg_temp.check_result('Scorecard counts checks, right / wrong, shared quotes; gates are not ready on a few results',
  (SELECT (v->>'checks')::int>=7 AND (v->>'unavailable')::int>=1 AND (v->>'shared_quotes')::int>=1
     AND EXISTS (SELECT 1 FROM jsonb_array_elements(v->'by_decision') d WHERE d->>'decision'='completed' AND (d->>'right_n')::int>=1 AND (d->>'wrong')::int>=1)
     AND (SELECT NOT (g->>'ready')::boolean FROM jsonb_array_elements(v->'gates') g WHERE g->>'rule'='payment_pending')
     AND EXISTS (SELECT 1 FROM jsonb_array_elements(v->'review') r WHERE r->>'job_id'='LG-D' AND r->>'verdict'='wrong')
   FROM card));

-- 7. Mode On with per-rule automatic moves ----------------------------------------
-- The setting's revision, read as the owner (users never read the private table).
CREATE TEMP TABLE cfg AS SELECT changed_at FROM marshmallow_private.job_start_config;
GRANT SELECT ON cfg TO authenticated;
SELECT set_config('request.jwt.claim.sub','17300000-0000-4000-8000-000000000001',true);
SET LOCAL ROLE authenticated;
SELECT pg_temp.check_error('Automatic flags must be true or false',
  format($q$SELECT public.job_start_monitor(jsonb_build_object('action','configure','mode','on','reason','Trial reviewed: test','expectedChangedAt',%L,'autoPaymentPending','no'))$q$,
    (SELECT changed_at FROM cfg)),'22023');
SELECT public.job_start_monitor(jsonb_build_object('action','configure','mode','on','reason','Payment Pending stays manual for now',
  'expectedChangedAt',(SELECT changed_at FROM cfg),'autoJobInProgress',true,'autoPaymentPending',false));
RESET ROLE;
SELECT pg_temp.check_result('Configure saves the automatic moves and audits them',
  (SELECT mode='on' AND auto_job_in_progress AND NOT auto_payment_pending FROM marshmallow_private.job_start_config)
  AND EXISTS (SELECT 1 FROM public.activity_logs WHERE action='job_start_monitor_configure'
    AND details LIKE 'Mode on (automatic: Job in Progress yes, Payment Pending no): Payment Pending stays manual for now'));

INSERT INTO public.leads(id,job_id,customer_name,customer_phone,status,tech_name,tech_number,scheduled_date,scheduled_time_start,scheduled_time_end,customer_schedule_requirements,created_at)
SELECT v.id::uuid,v.job,v.name,v.phone,v.status,'Synthetic tech','(555) 073-0001',(now() AT TIME ZONE 'America/New_York')::date-1,
  time '09:00',time '11:00','Agreed window',now()-interval '6 days'
FROM (VALUES
 ('17300000-0000-4000-8000-0000000000b8','LG-H','Hotel Synthetic','(555) 073-0172','scheduled'),
 ('17300000-0000-4000-8000-0000000000b9','LG-I','India Synthetic','(555) 073-0182','scheduled'),
 ('17300000-0000-4000-8000-0000000000ba','LG-J','Juliet Synthetic','(555) 073-0192','job_in_progress')) v(id,job,name,phone,status);
INSERT INTO public.quo_conversations(id,customer_number,number_id,last_message_time)
SELECT ('17300000-0000-4000-8000-00000001'||n)::uuid,'+1555073'||n,'17300000-0000-4000-8000-000000000999',now()-interval '1 hour'
FROM unnest(ARRAY['0172','0182','0192']) n;
INSERT INTO public.quo_messages(id,conversation_id,quo_message_id,sender,direction,text,message_time) VALUES
 (gen_random_uuid(),'17300000-0000-4000-8000-000000010172','lg-h-yes','customer','inbound','Yes he came, he is working now',now()-interval '1 hour'),
 (gen_random_uuid(),'17300000-0000-4000-8000-000000010001','lg-i-done','customer','inbound','India job done',now()-interval '40 minutes'),
 (gen_random_uuid(),'17300000-0000-4000-8000-000000010192','lg-j-problem','customer','inbound','Nobody came',now()-interval '3 hours'),
 (gen_random_uuid(),'17300000-0000-4000-8000-000000010001','lg-j-done','customer','inbound','Juliet finished',now()-interval '30 minutes');
UPDATE marshmallow_private.job_start_queue SET available_at=now()+interval '1 day';
SET LOCAL ROLE service_role;
INSERT INTO batch SELECT public.claim_job_start_checks();
SELECT pg_temp.check_result('Mode On checks finish',
  pg_temp.finish('LG-H','{"decision":"checked","reason":"Customer confirmed.","customer_quote":"Yes he came, he is working now","blocked":false}')
  AND pg_temp.finish('LG-I','{"decision":"checked","reason":"Done.","completed_quote":"India job done","blocked":false}'));
RESET ROLE;
SELECT pg_temp.check_result('On: the automatic rule moves (AI marker, agreed schedule unchanged); the manual one sends an approval',
  (SELECT status='job_in_progress' AND status_source='ai' AND scheduled_time_start=time '09:00' AND customer_schedule_requirements='Agreed window'
   FROM public.leads WHERE job_id='LG-H')
  AND (SELECT status='scheduled' AND status_source IS NULL FROM public.leads WHERE job_id='LG-I')
  AND (SELECT bool_and(n.message LIKE '%Approval needed: check and move it to Payment Pending%') FROM public.notifications n JOIN public.leads l ON l.id=n.lead_id
       WHERE l.job_id='LG-I' AND n.kind='ai_payment_suggestion')
  AND pg_temp.open_alerts('LG-I','ai_payment_suggestion')>0);
SELECT pg_temp.check_result('The AI''s own move does not judge its check',
  (pg_temp.lastlog('LG-H')).outcome_status IS NULL AND (pg_temp.lastlog('LG-H')).applied);
UPDATE public.leads SET status='scheduled' WHERE job_id='LG-H';
SELECT pg_temp.check_result('A person putting the AI move back judges it wrong',
  (SELECT marshmallow_private.job_start_verdict(decision,status_at_check,review,outcome_status)='wrong' FROM pg_temp.lastlog('LG-H') g));

-- Payment Pending automatic too: a completion after a problem still waits for a person.
UPDATE cfg SET changed_at=(SELECT changed_at FROM marshmallow_private.job_start_config);
SELECT set_config('request.jwt.claim.sub','17300000-0000-4000-8000-000000000001',true);
SET LOCAL ROLE authenticated;
SELECT public.job_start_monitor(jsonb_build_object('action','configure','mode','on','reason','Payment Pending automatic test',
  'expectedChangedAt',(SELECT changed_at FROM cfg),'autoPaymentPending',true));
RESET ROLE;
UPDATE marshmallow_private.job_start_queue SET available_at=now()+interval '1 day';
UPDATE marshmallow_private.job_start_queue SET available_at=now()-interval '1 minute', state='pending'
  WHERE lead_id='17300000-0000-4000-8000-0000000000ba';
SET LOCAL ROLE service_role;
INSERT INTO batch SELECT public.claim_job_start_checks();
SELECT pg_temp.check_result('On check finishes',
  pg_temp.finish('LG-J','{"decision":"checked","reason":"Done after a problem.","completed_quote":"Juliet finished","blocked":true,"block_side":"customer","block_quote":"Nobody came"}'));
RESET ROLE;
SELECT pg_temp.check_result('On + automatic Payment Pending: a completion after a problem is never moved automatically',
  (SELECT status='job_in_progress' AND status_source IS NULL FROM public.leads WHERE job_id='LG-J')
  AND pg_temp.q('LG-J')->>'decision'='completed' AND (pg_temp.q('LG-J')->>'after_problem')::boolean
  AND NOT (pg_temp.q('LG-J')->>'applied')::boolean AND pg_temp.open_alerts('LG-J','ai_payment_suggestion')>0);

SELECT pg_temp.check_result('No AI move set Paid, Partial Paid or Cancelled; agreed schedules unchanged',
  NOT EXISTS (SELECT 1 FROM public.leads WHERE job_id LIKE 'LG-%' AND status_source='ai' AND status IN ('paid','partial_paid','cancelled'))
  AND (SELECT bool_and(scheduled_time_start=time '09:00' AND scheduled_time_end=time '11:00' AND customer_schedule_requirements='Agreed window')
       FROM public.leads WHERE job_id LIKE 'LG-%'));

SELECT name,result FROM checks ORDER BY name;
ROLLBACK;
