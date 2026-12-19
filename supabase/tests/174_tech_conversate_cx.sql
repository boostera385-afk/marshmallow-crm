-- WRITE-BASED, ISOLATED ONLY. Never run against the shared production project.
-- Covers 20261231002900 (manager's request 2026-12-19):
--   * "work started" wording (arrived / on site / "he is here"); calls, "on my way",
--     plans, questions, rain / emergencies / postponing never count;
--   * AI approvers: the chosen Admins (none = every Admin) plus the Processors the
--     Admin switched on; a Processor added later starts off; CS Admin never;
--     switched-off Processors get no AI alert and cannot accept;
--   * Trial: technician AND customer talked -> Tech Conversate Cx approval; one side
--     -> approval naming that side; work started -> Job in Progress approval (from
--     Scheduled or Tech Conversate Cx); completion -> Payment Pending approval;
--     a problem (incl. an emergency postponement) -> nothing moves, no alert
--     (the "Job delayed" flag was dropped on 2026-12-19);
--   * a claimed "work started" that is not plainly said is refused and logged;
--   * a Job in Progress lead is only checked for a completion;
--   * accept targets per decision, stale target refused, CS Admin refused; reject
--     works on a problem; retry and the panel include Tech Conversate Cx;
--   * mode On: automatic Tech Conversate Cx and Job in Progress with the AI marker,
--     audited, alerted; work started after a problem always waits for a person;
--     a rule not ticked sends an approval; alerts close when the lead moves on;
--   * verdicts, scorecard gate and explain know the new status; the agreed schedule
--     is never written; AI never sets Paid / Partial Paid / Cancelled.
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

-- Users: 1 Admin, 2 and 3 Processors, 4 CS Admin.
INSERT INTO auth.users(id,email) SELECT ('17400000-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid,'tc-'||n||'@example.invalid' FROM generate_series(1,4) n;
INSERT INTO public.profiles(id,full_name) SELECT id,'TC user '||right(id::text,1) FROM auth.users WHERE id::text LIKE '17400000-%';
INSERT INTO public.user_roles(user_id,role) VALUES
 ('17400000-0000-4000-8000-000000000001','admin'),('17400000-0000-4000-8000-000000000002','processor'),
 ('17400000-0000-4000-8000-000000000003','processor'),('17400000-0000-4000-8000-000000000004','cs_admin');

-- 1. Wording and verdicts ------------------------------------------------------------
SELECT pg_temp.check_result('Work started: arrived / on site / he is here count; a call, on my way, plans, questions, rain and emergencies do not',
  marshmallow_private.job_start_started_wording('I''m here at Alfa''s')
  AND marshmallow_private.job_start_started_wording('Arrived')
  AND marshmallow_private.job_start_started_wording('On site now')
  AND marshmallow_private.job_start_started_wording('He is here')
  AND marshmallow_private.job_start_started_wording('The tech arrived')
  AND marshmallow_private.job_start_started_wording('I''m here. Will send pics later')
  AND NOT marshmallow_private.job_start_started_wording('Talked to her, heading there now')
  AND NOT marshmallow_private.job_start_started_wording('On my way')
  AND NOT marshmallow_private.job_start_started_wording('He called me this morning')
  AND NOT marshmallow_private.job_start_started_wording('Will start at 3')
  AND NOT marshmallow_private.job_start_started_wording('He is not here yet')
  AND NOT marshmallow_private.job_start_started_wording('Can''t come today, it''s raining')
  AND NOT marshmallow_private.job_start_started_wording('Family emergency, he is not coming')
  AND NOT marshmallow_private.job_start_started_wording('Is he there?')
  AND NOT marshmallow_private.job_start_started_wording(''));
SELECT pg_temp.check_result('Verdicts know Tech Conversate Cx, work started and old results',
  marshmallow_private.job_start_verdict('conversation','scheduled',NULL,'tech_conversate_cx')='right'
  AND marshmallow_private.job_start_verdict('conversation','scheduled',NULL,'needs_reschedule')='wrong'
  AND marshmallow_private.job_start_verdict('suggested','scheduled',NULL,'tech_conversate_cx')='right'
  AND marshmallow_private.job_start_verdict('started','tech_conversate_cx',NULL,'job_in_progress')='right'
  AND marshmallow_private.job_start_verdict('started','scheduled',NULL,'tech_conversate_cx')='wrong'
  AND marshmallow_private.job_start_verdict('confirmed','scheduled',NULL,'job_in_progress')='right'
  AND marshmallow_private.job_start_verdict('blocked','scheduled',NULL,'needs_reschedule')='right'
  AND marshmallow_private.job_start_verdict('blocked','scheduled',NULL,'tech_conversate_cx')='right'
  AND marshmallow_private.job_start_verdict('not_yet','scheduled',NULL,'tech_conversate_cx')='missed'
  AND marshmallow_private.job_start_verdict('not_yet','tech_conversate_cx',NULL,'job_in_progress')='missed'
  AND marshmallow_private.job_start_verdict('not_yet','tech_conversate_cx',NULL,'needs_reschedule')='right');

-- 2. Approvers: the chosen / every Admin, and the Processors switched on -----------
SELECT pg_temp.check_result('The one-time "switch every Processor on" step ran (once, recorded)',
  (SELECT approvers_processors_seeded_at IS NOT NULL FROM marshmallow_private.job_start_config));
SELECT pg_temp.check_result('Processors added after it start off: approvers are every Admin only; never CS Admin',
  (SELECT '17400000-0000-4000-8000-000000000001'::uuid = ANY (a) AND NOT '17400000-0000-4000-8000-000000000002'::uuid = ANY (a) AND NOT '17400000-0000-4000-8000-000000000003'::uuid = ANY (a)
     AND NOT '17400000-0000-4000-8000-000000000004'::uuid = ANY (a)
   FROM (SELECT marshmallow_private.ai_job_approvers() a) x));
SELECT set_config('request.jwt.claim.sub','17400000-0000-4000-8000-000000000002',true);
SET LOCAL ROLE authenticated;
SELECT pg_temp.check_error('A Processor cannot switch approvers',
  $q$SELECT public.job_start_monitor('{"action":"approvers","approverIds":["17400000-0000-4000-8000-000000000002"],"reason":"Switch myself on please"}')$q$,'42501');
RESET ROLE;
SELECT set_config('request.jwt.claim.sub','17400000-0000-4000-8000-000000000001',true);
SET LOCAL ROLE authenticated;
SELECT pg_temp.check_error('CS Admin cannot be switched on',
  $q$SELECT public.job_start_monitor('{"action":"approvers","approverIds":["17400000-0000-4000-8000-000000000004"],"reason":"Try CS Admin as approver"}')$q$,'22023');
SELECT public.job_start_monitor('{"action":"approvers","approverIds":["17400000-0000-4000-8000-000000000002"],"reason":"Processor 2 approves AI moves"}');
RESET ROLE;
SELECT pg_temp.check_result('Admin switches Processor 2 on: every Admin (none chosen) + Processor 2, not Processor 3; audited',
  (SELECT '17400000-0000-4000-8000-000000000001'::uuid = ANY (a) AND '17400000-0000-4000-8000-000000000002'::uuid = ANY (a) AND NOT '17400000-0000-4000-8000-000000000003'::uuid = ANY (a)
   FROM (SELECT marshmallow_private.ai_job_approvers() a) x)
  AND EXISTS (SELECT 1 FROM public.activity_logs WHERE action='job_start_monitor_approvers'
    AND details LIKE 'AI approvers: %TC user 2%(all Admins). Processor 2 approves AI moves'));

-- 3. Jobs (one technician, synthetic), appointment yesterday 09:00 -----------------
INSERT INTO public.leads(id,job_id,customer_name,customer_phone,status,tech_name,tech_number,scheduled_date,scheduled_time_start,scheduled_time_end,customer_schedule_requirements,created_at)
SELECT v.id::uuid,v.job,v.name,v.phone,v.status,'Synthetic tech','(555) 074-0001',(now() AT TIME ZONE 'America/New_York')::date-1,
  time '09:00',time '11:00','Agreed window',now()-interval '6 days'
FROM (VALUES
 ('17400000-0000-4000-8000-0000000000a1','TC-A','Alfa Synthetic','(555) 074-0102','scheduled'),
 ('17400000-0000-4000-8000-0000000000b1','TC-B','Bravo Synthetic','(555) 074-0112','scheduled'),
 ('17400000-0000-4000-8000-0000000000c1','TC-C','Charlie Synthetic','(555) 074-0122','scheduled'),
 ('17400000-0000-4000-8000-0000000000d1','TC-D','Delta Synthetic','(555) 074-0132','tech_conversate_cx'),
 ('17400000-0000-4000-8000-0000000000e1','TC-E','Echo Synthetic','(555) 074-0142','scheduled'),
 ('17400000-0000-4000-8000-0000000000f1','TC-F','Foxtrot Synthetic','(555) 074-0152','tech_conversate_cx'),
 ('17400000-0000-4000-8000-0000000000a2','TC-G','Golf Synthetic','(555) 074-0162','scheduled'),
 ('17400000-0000-4000-8000-0000000000a3','TC-H','Hotel Synthetic','(555) 074-0172','job_in_progress')) v(id,job,name,phone,status);
INSERT INTO public.quo_conversations(id,customer_number,number_id,last_message_time)
SELECT ('17400000-0000-4000-8000-00000001'||n)::uuid,'+1555074'||n,'17400000-0000-4000-8000-000000000999',now()-interval '1 hour'
FROM unnest(ARRAY['0001','0102','0112','0122','0132','0142','0152','0162','0172']) n;
INSERT INTO public.quo_messages(id,conversation_id,quo_message_id,sender,direction,text,message_time) VALUES
 -- Technician chat (one technician, many jobs).
 (gen_random_uuid(),'17400000-0000-4000-8000-000000010001','tc-a-talk','customer','inbound','Talked to Alfa, going at 3',now()-interval '2 hours'),
 (gen_random_uuid(),'17400000-0000-4000-8000-000000010001','tc-c-here','customer','inbound','I''m here at Charlie''s',now()-interval '90 minutes'),
 (gen_random_uuid(),'17400000-0000-4000-8000-000000010001','tc-f-done','customer','inbound','Foxtrot all done',now()-interval '80 minutes'),
 (gen_random_uuid(),'17400000-0000-4000-8000-000000010001','tc-g-omw','customer','inbound','On my way to Golf',now()-interval '70 minutes'),
 -- Customer chats.
 (gen_random_uuid(),'17400000-0000-4000-8000-000000010102','tc-a-yes','customer','inbound','Yes he called me',now()-interval '100 minutes'),
 (gen_random_uuid(),'17400000-0000-4000-8000-000000010112','tc-b-called','customer','inbound','He called me this morning',now()-interval '100 minutes'),
 (gen_random_uuid(),'17400000-0000-4000-8000-000000010132','tc-d-here','customer','inbound','He is here now',now()-interval '60 minutes'),
 (gen_random_uuid(),'17400000-0000-4000-8000-000000010142','tc-e-emergency','customer','inbound','Family emergency, we have to postpone',now()-interval '60 minutes'),
 (gen_random_uuid(),'17400000-0000-4000-8000-000000010172','tc-h-here','customer','inbound','He is here',now()-interval '60 minutes');

CREATE TEMP TABLE batch(value jsonb);
GRANT ALL ON batch TO service_role;
CREATE FUNCTION pg_temp.finish(job text, result jsonb) RETURNS boolean LANGUAGE sql AS $$
  SELECT public.finish_job_start_check(jsonb_build_object('lead_id',r->>'lead_id','lease',r->>'lease','generation',(r->>'generation')::int,
    'config_changed_at',b.value->>'config_changed_at','result',result))
  FROM batch b, jsonb_array_elements(b.value->'rows') r WHERE r->>'job_id'=job ORDER BY b.value->>'config_changed_at' DESC LIMIT 1;
$$;
GRANT EXECUTE ON FUNCTION pg_temp.finish(text,jsonb) TO service_role;
CREATE FUNCTION pg_temp.q(job text) RETURNS jsonb LANGUAGE sql AS $$
  SELECT q.result FROM marshmallow_private.job_start_queue q JOIN public.leads l ON l.id=q.lead_id WHERE l.job_id=job;
$$;
CREATE FUNCTION pg_temp.lastlog(job text) RETURNS marshmallow_private.job_start_check_log LANGUAGE sql AS $$
  SELECT g FROM marshmallow_private.job_start_check_log g JOIN public.leads l ON l.id=g.lead_id WHERE l.job_id=job ORDER BY g.id DESC LIMIT 1;
$$;
CREATE FUNCTION pg_temp.open_alerts(job text, k text) RETURNS integer LANGUAGE sql AS $$
  SELECT count(*)::int FROM public.notifications n JOIN public.leads l ON l.id=n.lead_id WHERE l.job_id=job AND n.kind=k AND NOT n.read AND n.resolved_at IS NULL;
$$;
CREATE FUNCTION pg_temp.open_alerts_for(job text, k text, who uuid) RETURNS integer LANGUAGE sql AS $$
  SELECT count(*)::int FROM public.notifications n JOIN public.leads l ON l.id=n.lead_id
  WHERE l.job_id=job AND n.kind=k AND n.user_id=who AND NOT n.read AND n.resolved_at IS NULL;
$$;
-- Claim only the given jobs (the claim takes at most 5 at a time).
CREATE FUNCTION pg_temp.claim(jobs text[]) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  PERFORM marshmallow_private.job_start_refresh_queue('America/New_York');
  UPDATE marshmallow_private.job_start_queue SET available_at=now()+interval '1 day';
  UPDATE marshmallow_private.job_start_queue SET available_at=now()-interval '1 minute', state='pending'
    WHERE lead_id IN (SELECT id FROM public.leads WHERE job_id = ANY (jobs));
  SET LOCAL ROLE service_role;
  INSERT INTO batch SELECT public.claim_job_start_checks();
  RESET ROLE;
END $$;

-- 4. Trial (mode as left by the migrations) ----------------------------------------
SELECT pg_temp.check_result('Mode is Trial before the On checks', (SELECT mode='trial' FROM marshmallow_private.job_start_config));
SELECT pg_temp.claim(ARRAY['TC-A','TC-B','TC-C','TC-D','TC-E']);
SELECT pg_temp.check_result('Tech Conversate Cx and Scheduled jobs are claimed',
  (SELECT count(*) FROM batch b, jsonb_array_elements(b.value->'rows') r WHERE r->>'job_id' IN ('TC-A','TC-B','TC-C','TC-D','TC-E'))=5);
SET LOCAL ROLE service_role;
SELECT pg_temp.check_result('Trial round 1 finishes',
  pg_temp.finish('TC-A','{"decision":"checked","reason":"Both talked.","tech_quote":"Talked to Alfa, going at 3","customer_quote":"Yes he called me","blocked":false,"rules_version":3}')
  AND pg_temp.finish('TC-B','{"decision":"checked","reason":"Customer says he called.","customer_quote":"He called me this morning","blocked":false}')
  AND pg_temp.finish('TC-C','{"decision":"checked","reason":"Tech is there.","started_quote":"I''m here at Charlie''s","started_side":"technician","blocked":false}')
  AND pg_temp.finish('TC-D','{"decision":"checked","reason":"Customer says he is here.","started_quote":"He is here now","started_side":"customer","blocked":false}')
  AND pg_temp.finish('TC-E','{"decision":"checked","reason":"Emergency.","blocked":true,"block_side":"customer","block_quote":"Family emergency, we have to postpone"}'));
RESET ROLE;
SELECT pg_temp.claim(ARRAY['TC-F','TC-G','TC-H']);
SET LOCAL ROLE service_role;
SELECT pg_temp.check_result('Trial round 2 finishes',
  pg_temp.finish('TC-F','{"decision":"checked","reason":"Done.","completed_quote":"Foxtrot all done","blocked":false}')
  AND pg_temp.finish('TC-G','{"decision":"checked","reason":"On the way.","started_quote":"On my way to Golf","started_side":"technician","blocked":false}')
  AND pg_temp.finish('TC-H','{"decision":"checked","reason":"He is there.","started_quote":"He is here","started_side":"customer","blocked":false}'));
RESET ROLE;

SELECT pg_temp.check_result('Trial: nothing moved, no AI marker',
  (SELECT bool_and(status_source IS NULL) FROM public.leads WHERE job_id LIKE 'TC-%')
  AND (SELECT string_agg(job_id||'='||status, ',' ORDER BY job_id) FROM public.leads WHERE job_id LIKE 'TC-%')
    ='TC-A=scheduled,TC-B=scheduled,TC-C=scheduled,TC-D=tech_conversate_cx,TC-E=scheduled,TC-F=tech_conversate_cx,TC-G=scheduled,TC-H=job_in_progress');
SELECT pg_temp.check_result('Both sides talked -> conversation, Tech Conversate Cx approval to the Admin and the switched-on Processor only',
  pg_temp.q('TC-A')->>'decision'='conversation' AND (pg_temp.q('TC-A')->>'score')::int=100
  AND pg_temp.open_alerts_for('TC-A','ai_conversate_suggestion','17400000-0000-4000-8000-000000000001')=1
  AND pg_temp.open_alerts_for('TC-A','ai_conversate_suggestion','17400000-0000-4000-8000-000000000002')=1
  AND pg_temp.open_alerts_for('TC-A','ai_conversate_suggestion','17400000-0000-4000-8000-000000000003')=0
  AND pg_temp.open_alerts_for('TC-A','ai_conversate_suggestion','17400000-0000-4000-8000-000000000004')=0
  AND (SELECT bool_and(n.message LIKE '%both say they talked. Trial: check and move it to Tech Conversate Cx%') FROM public.notifications n
       JOIN public.leads l ON l.id=n.lead_id WHERE l.job_id='TC-A' AND n.kind='ai_conversate_suggestion')
  AND pg_temp.open_alerts('TC-A','ai_job_suggestion')=0);
SELECT pg_temp.check_result('One side only -> suggestion naming the customer (60%)',
  pg_temp.q('TC-B')->>'decision'='suggested' AND (pg_temp.q('TC-B')->>'score')::int=60
  AND (SELECT bool_and(n.message LIKE '%only the customer says the technician contacted them%') FROM public.notifications n
       JOIN public.leads l ON l.id=n.lead_id WHERE l.job_id='TC-B' AND n.kind='ai_conversate_suggestion'));
SELECT pg_temp.check_result('Work started (technician, Scheduled; customer, Tech Conversate Cx) -> Job in Progress approval',
  pg_temp.q('TC-C')->>'decision'='started' AND pg_temp.q('TC-C')->>'started_side'='technician' AND pg_temp.q('TC-C')->>'started_quote'='I''m here at Charlie''s'
  AND pg_temp.q('TC-D')->>'decision'='started' AND pg_temp.q('TC-D')->>'started_side'='customer'
  AND pg_temp.open_alerts('TC-C','ai_job_suggestion')>0 AND pg_temp.open_alerts('TC-D','ai_job_suggestion')>0
  AND (SELECT bool_and(n.message LIKE '%the work has started. Trial: check and move it to Job in Progress. Customer said: "He is here now"%') FROM public.notifications n
       JOIN public.leads l ON l.id=n.lead_id WHERE l.job_id='TC-D' AND n.kind='ai_job_suggestion')
  AND pg_temp.open_alerts('TC-C','ai_conversate_suggestion')=0);
SELECT pg_temp.check_result('Emergency postponement -> an ordinary problem: nothing moves, no AI alert, no kind; quote logged',
  pg_temp.q('TC-E')->>'decision'='blocked' AND NOT pg_temp.q('TC-E') ? 'block_kind'
  AND NOT EXISTS (SELECT 1 FROM public.notifications n JOIN public.leads l ON l.id=n.lead_id WHERE l.job_id='TC-E' AND n.kind LIKE 'ai\_%')
  AND (pg_temp.lastlog('TC-E')).block_quote_at IS NOT NULL);
SELECT pg_temp.check_result('Completion on a Tech Conversate Cx job -> Payment Pending approval',
  pg_temp.q('TC-F')->>'decision'='completed' AND pg_temp.open_alerts('TC-F','ai_payment_suggestion')>0);
SELECT pg_temp.check_result('"On my way" claimed as work started is refused and logged; nothing yet',
  pg_temp.q('TC-G')->>'decision'='not_yet' AND pg_temp.q('TC-G')->>'started_quote' IS NULL
  AND (pg_temp.lastlog('TC-G')).rejected @> '[{"claim":"work_started","why":"not_started_wording"}]'::jsonb
  AND pg_temp.open_alerts('TC-G','ai_job_suggestion')=0);
SELECT pg_temp.check_result('A Job in Progress job is only checked for a completion',
  pg_temp.q('TC-H')->>'decision'='not_yet' AND pg_temp.open_alerts('TC-H','ai_job_suggestion')=0);
SELECT pg_temp.check_result('Check log keeps the started quote, its time and who said it',
  (SELECT started_quote='He is here now' AND started_side='customer' AND started_quote_at IS NOT NULL AND status_at_check='tech_conversate_cx'
   FROM pg_temp.lastlog('TC-D') g));

-- 5. Panel and approvals ----------------------------------------------------------
SELECT set_config('request.jwt.claim.sub','17400000-0000-4000-8000-000000000003',true);
SET LOCAL ROLE authenticated;
CREATE TEMP TABLE panel_off AS SELECT public.job_start_monitor('{"action":"status"}') AS v;
SELECT pg_temp.check_error('A switched-off Processor cannot accept',
  $q$SELECT public.job_start_monitor('{"action":"accept","leadId":"17400000-0000-4000-8000-0000000000a1","to":"tech_conversate_cx"}')$q$,'42501');
SELECT pg_temp.check_error('A switched-off Processor cannot mark a result wrong',
  $q$SELECT public.job_start_monitor('{"action":"reject","leadId":"17400000-0000-4000-8000-0000000000a1"}')$q$,'42501');
RESET ROLE;
SELECT pg_temp.check_result('A switched-off Processor still sees the panel, without approving',
  (SELECT NOT (v->>'can_approve')::boolean AND EXISTS (SELECT 1 FROM jsonb_array_elements(v->'rows') r WHERE r->>'job_id'='TC-D') FROM panel_off));
SELECT set_config('request.jwt.claim.sub','17400000-0000-4000-8000-000000000002',true);
SET LOCAL ROLE authenticated;
CREATE TEMP TABLE panel AS SELECT public.job_start_monitor('{"action":"status"}') AS v;
RESET ROLE;
SELECT pg_temp.check_result('A switched-on Processor sees Tech Conversate Cx jobs in the panel and can approve',
  (SELECT (v->>'can_approve')::boolean AND EXISTS (SELECT 1 FROM jsonb_array_elements(v->'rows') r WHERE r->>'job_id'='TC-D' AND r->>'status'='tech_conversate_cx')
     AND v ? 'auto_tech_conversate' AND v->'approver_options' = 'null'::jsonb FROM panel));
SELECT set_config('request.jwt.claim.sub','17400000-0000-4000-8000-000000000001',true);
SET LOCAL ROLE authenticated;
CREATE TEMP TABLE panel_admin AS SELECT public.job_start_monitor('{"action":"status"}') AS v;
RESET ROLE;
SELECT pg_temp.check_result('Admin sees each Processor''s switch (2 on, 3 off) and no Admin chosen (default)',
  (SELECT (v->>'approvers_default')::boolean FROM panel_admin)
  AND (SELECT string_agg((o->>'id')||'='||(o->>'selected'), ',' ORDER BY o->>'id') FROM panel_admin, jsonb_array_elements(v->'approver_options') o
       WHERE o->>'id' IN ('17400000-0000-4000-8000-000000000002','17400000-0000-4000-8000-000000000003'))
    ='17400000-0000-4000-8000-000000000002=true,17400000-0000-4000-8000-000000000003=false'
  AND (SELECT count(*) FROM panel_admin, jsonb_array_elements(v->'approvers') a
       WHERE a->>'id' IN ('17400000-0000-4000-8000-000000000001','17400000-0000-4000-8000-000000000002','17400000-0000-4000-8000-000000000003'))=2);

SELECT set_config('request.jwt.claim.sub','17400000-0000-4000-8000-000000000004',true);
SET LOCAL ROLE authenticated;
SELECT pg_temp.check_error('CS Admin cannot accept AI results',
  $q$SELECT public.job_start_monitor('{"action":"accept","leadId":"17400000-0000-4000-8000-0000000000a1","to":"tech_conversate_cx"}')$q$,'42501');
RESET ROLE;
SELECT set_config('request.jwt.claim.sub','17400000-0000-4000-8000-000000000002',true);
SET LOCAL ROLE authenticated;
SELECT pg_temp.check_error('A stale target is refused (contact is not Job in Progress)',
  $q$SELECT public.job_start_monitor('{"action":"accept","leadId":"17400000-0000-4000-8000-0000000000a1","to":"job_in_progress"}')$q$,'PT409');
SELECT pg_temp.check_error('Nothing to accept when there is no result to approve',
  $q$SELECT public.job_start_monitor('{"action":"accept","leadId":"17400000-0000-4000-8000-0000000000a3"}')$q$,'PT409');
CREATE TEMP TABLE accepted AS SELECT public.job_start_monitor('{"action":"accept","leadId":"17400000-0000-4000-8000-0000000000a1","to":"tech_conversate_cx"}') AS v;
SELECT public.job_start_monitor('{"action":"accept","leadId":"17400000-0000-4000-8000-0000000000c1","to":"job_in_progress"}');
SELECT public.job_start_monitor('{"action":"accept","leadId":"17400000-0000-4000-8000-0000000000d1","to":"job_in_progress"}');
SELECT public.job_start_monitor('{"action":"accept","leadId":"17400000-0000-4000-8000-0000000000f1","to":"payment_pending"}');
SELECT public.job_start_monitor('{"action":"reject","leadId":"17400000-0000-4000-8000-0000000000e1","note":"Customer only moved it to tomorrow"}');
SELECT public.job_start_monitor('{"action":"retry","leadId":"17400000-0000-4000-8000-0000000000a1"}');
RESET ROLE;
SELECT pg_temp.check_result('A Processor accepts: Scheduled -> Tech Conversate Cx; Scheduled / Tech Conversate Cx -> Job in Progress; Tech Conversate Cx -> Payment Pending',
  (SELECT v->>'status' FROM accepted)='tech_conversate_cx'
  AND (SELECT string_agg(job_id||'='||status, ',' ORDER BY job_id) FROM public.leads WHERE job_id IN ('TC-A','TC-C','TC-D','TC-F'))
    ='TC-A=tech_conversate_cx,TC-C=job_in_progress,TC-D=job_in_progress,TC-F=payment_pending'
  AND (SELECT bool_and(status_source IS NULL) FROM public.leads WHERE job_id IN ('TC-A','TC-C','TC-D','TC-F'))
  AND EXISTS (SELECT 1 FROM public.activity_logs WHERE target_id='17400000-0000-4000-8000-0000000000a1' AND action='status_changed'
    AND details LIKE '%accepted the AI suggestion: TC-A to Tech Conversate Cx.%'));
SELECT pg_temp.check_result('Approval alerts close when the lead moves on; a problem can be marked wrong; lead unchanged',
  pg_temp.open_alerts('TC-A','ai_conversate_suggestion')=0 AND pg_temp.open_alerts('TC-C','ai_job_suggestion')=0
  AND pg_temp.open_alerts('TC-D','ai_job_suggestion')=0 AND pg_temp.open_alerts('TC-F','ai_payment_suggestion')=0
  AND (pg_temp.lastlog('TC-E')).review='rejected'
  AND (SELECT status FROM public.leads WHERE job_id='TC-E')='scheduled');
SELECT pg_temp.check_result('Retry works on a Tech Conversate Cx job',
  (SELECT q.state='pending' FROM marshmallow_private.job_start_queue q WHERE q.lead_id='17400000-0000-4000-8000-0000000000a1'));
SELECT pg_temp.check_result('Accepted results are judged right by the review',
  (SELECT marshmallow_private.job_start_verdict(decision,status_at_check,review,outcome_status)='right' FROM pg_temp.lastlog('TC-A') g)
  AND (SELECT marshmallow_private.job_start_verdict(decision,status_at_check,review,outcome_status)='right' FROM pg_temp.lastlog('TC-D') g));

-- 6. Mode On: automatic Tech Conversate Cx and Job in Progress -----------------------
CREATE TEMP TABLE cfg AS SELECT changed_at FROM marshmallow_private.job_start_config;
GRANT SELECT, UPDATE ON cfg TO authenticated;
SELECT set_config('request.jwt.claim.sub','17400000-0000-4000-8000-000000000001',true);
SET LOCAL ROLE authenticated;
SELECT pg_temp.check_error('autoTechConversate must be true or false',
  format($q$SELECT public.job_start_monitor(jsonb_build_object('action','configure','mode','on','reason','Contact automatic test','expectedChangedAt',%L,'autoTechConversate','yes'))$q$,
    (SELECT changed_at FROM cfg)),'22023');
SELECT public.job_start_monitor(jsonb_build_object('action','configure','mode','on','reason','Contact and work started automatic',
  'expectedChangedAt',(SELECT changed_at FROM cfg),'autoTechConversate',true,'autoJobInProgress',true,'autoPaymentPending',false));
RESET ROLE;
SELECT set_config('request.jwt.claim.sub','17400000-0000-4000-8000-000000000002',true);
SET LOCAL ROLE authenticated;
SELECT pg_temp.check_error('A Processor cannot change the mode',
  format($q$SELECT public.job_start_monitor(jsonb_build_object('action','configure','mode','off','reason','Processor tries this'))$q$),'42501');
RESET ROLE;
SELECT pg_temp.check_result('Configure saves the Tech Conversate Cx rule and audits it',
  (SELECT mode='on' AND auto_tech_conversate AND auto_job_in_progress AND NOT auto_payment_pending FROM marshmallow_private.job_start_config)
  AND EXISTS (SELECT 1 FROM public.activity_logs WHERE action='job_start_monitor_configure'
    AND details LIKE 'Mode on (automatic: Tech Conversate Cx yes, Job in Progress yes, Payment Pending no): Contact and work started automatic'));

INSERT INTO public.leads(id,job_id,customer_name,customer_phone,status,tech_name,tech_number,scheduled_date,scheduled_time_start,scheduled_time_end,customer_schedule_requirements,created_at)
SELECT v.id::uuid,v.job,v.name,v.phone,v.status,'Synthetic tech','(555) 074-0001',(now() AT TIME ZONE 'America/New_York')::date-1,
  time '09:00',time '11:00','Agreed window',now()-interval '6 days'
FROM (VALUES
 ('17400000-0000-4000-8000-0000000000a4','TC-I','India Synthetic','(555) 074-0182','scheduled'),
 ('17400000-0000-4000-8000-0000000000a5','TC-J','Juliet Synthetic','(555) 074-0192','tech_conversate_cx'),
 ('17400000-0000-4000-8000-0000000000a6','TC-K','Kilo Synthetic','(555) 074-0202','scheduled'),
 ('17400000-0000-4000-8000-0000000000a7','TC-L','Lima Synthetic','(555) 074-0212','scheduled')) v(id,job,name,phone,status);
INSERT INTO public.quo_conversations(id,customer_number,number_id,last_message_time)
SELECT ('17400000-0000-4000-8000-00000001'||n)::uuid,'+1555074'||n,'17400000-0000-4000-8000-000000000999',now()-interval '1 hour'
FROM unnest(ARRAY['0182','0192','0202','0212']) n;
INSERT INTO public.quo_messages(id,conversation_id,quo_message_id,sender,direction,text,message_time) VALUES
 (gen_random_uuid(),'17400000-0000-4000-8000-000000010001','tc-i-talk','customer','inbound','Spoke with India, set for 2pm',now()-interval '50 minutes'),
 (gen_random_uuid(),'17400000-0000-4000-8000-000000010182','tc-i-yes','customer','inbound','Yes the tech texted me',now()-interval '45 minutes'),
 (gen_random_uuid(),'17400000-0000-4000-8000-000000010001','tc-j-here','customer','inbound','Arrived at Juliet',now()-interval '40 minutes'),
 (gen_random_uuid(),'17400000-0000-4000-8000-000000010202','tc-k-rain','customer','inbound','Too much rain, can he come later',now()-interval '3 hours'),
 (gen_random_uuid(),'17400000-0000-4000-8000-000000010202','tc-k-here','customer','inbound','He is here now',now()-interval '20 minutes'),
 (gen_random_uuid(),'17400000-0000-4000-8000-000000010001','tc-l-talk','customer','inbound','Talked to Lima',now()-interval '30 minutes'),
 (gen_random_uuid(),'17400000-0000-4000-8000-000000010212','tc-l-yes','customer','inbound','Yes he called',now()-interval '25 minutes');
SELECT pg_temp.claim(ARRAY['TC-I','TC-J','TC-K']);
SET LOCAL ROLE service_role;
SELECT pg_temp.check_result('Mode On checks finish',
  pg_temp.finish('TC-I','{"decision":"checked","reason":"Both talked.","tech_quote":"Spoke with India, set for 2pm","customer_quote":"Yes the tech texted me","blocked":false}')
  AND pg_temp.finish('TC-J','{"decision":"checked","reason":"Tech arrived.","started_quote":"Arrived at Juliet","started_side":"technician","blocked":false}')
  AND pg_temp.finish('TC-K','{"decision":"checked","reason":"Here after rain.","started_quote":"He is here now","started_side":"customer","blocked":true,"block_side":"customer","block_quote":"Too much rain, can he come later"}'));
RESET ROLE;
SELECT pg_temp.check_result('On: both sides talked -> Tech Conversate Cx with the AI marker, audited, alert to approvers; schedule unchanged',
  (SELECT status='tech_conversate_cx' AND status_source='ai' AND scheduled_time_start=time '09:00' AND customer_schedule_requirements='Agreed window'
   FROM public.leads WHERE job_id='TC-I')
  AND EXISTS (SELECT 1 FROM public.activity_logs WHERE user_name='AI Tech Conversate Cx' AND target_id='17400000-0000-4000-8000-0000000000a4'
    AND details::jsonb->>'message' LIKE 'AI moved TC-I to Tech Conversate Cx. Technician said: "Spoke with India, set for 2pm". Customer said: "Yes the tech texted me".%')
  AND pg_temp.open_alerts_for('TC-I','ai_tech_conversate','17400000-0000-4000-8000-000000000002')=1
  AND pg_temp.q('TC-I')->>'moved_to'='tech_conversate_cx' AND (pg_temp.lastlog('TC-I')).moved_to='tech_conversate_cx');
SELECT pg_temp.check_result('On: work started on a Tech Conversate Cx job -> Job in Progress with the AI marker',
  (SELECT status='job_in_progress' AND status_source='ai' FROM public.leads WHERE job_id='TC-J')
  AND EXISTS (SELECT 1 FROM public.activity_logs WHERE user_name='AI Job in Progress' AND target_id='17400000-0000-4000-8000-0000000000a5'
    AND details::jsonb->>'status_from'='tech_conversate_cx' AND details::jsonb->>'message' LIKE '%Technician said: "Arrived at Juliet"%'));
SELECT pg_temp.check_result('On: work started after a reported problem waits for a person, saying so',
  (SELECT status='scheduled' AND status_source IS NULL FROM public.leads WHERE job_id='TC-K')
  AND pg_temp.q('TC-K')->>'decision'='started' AND (pg_temp.q('TC-K')->>'after_problem')::boolean
  AND pg_temp.q('TC-K')->>'reason' LIKE 'Work started after the problem was reported.%'
  AND (SELECT bool_and(n.message LIKE '%A problem was reported before it. Approval needed%') FROM public.notifications n
       JOIN public.leads l ON l.id=n.lead_id WHERE l.job_id='TC-K' AND n.kind='ai_job_suggestion'));

-- Explain on the AI's Tech Conversate Cx move (Admin and Processor).
SELECT set_config('request.jwt.claim.sub','17400000-0000-4000-8000-000000000003',true);
SET LOCAL ROLE authenticated;
CREATE TEMP TABLE explained AS SELECT public.job_start_monitor('{"action":"explain","leadId":"17400000-0000-4000-8000-0000000000a4"}') AS v;
RESET ROLE;
SELECT pg_temp.check_result('Explain shows the AI Tech Conversate Cx move with both quotes',
  (SELECT v->'move'->>'by'='AI Tech Conversate Cx' AND v->'move'->>'status_to'='tech_conversate_cx'
     AND v->'move'->>'message' LIKE '%Customer said: "Yes the tech texted me"%' FROM explained));

-- A person moves TC-I on: the AI information alert closes, the move is judged.
SELECT set_config('request.jwt.claim.sub','17400000-0000-4000-8000-000000000002',true);
SET LOCAL ROLE authenticated;
UPDATE public.leads SET status='job_in_progress' WHERE job_id='TC-I';
RESET ROLE;
SELECT pg_temp.check_result('Leaving Tech Conversate Cx closes the AI alert; a person moving on judges it right',
  pg_temp.open_alerts('TC-I','ai_tech_conversate')=0
  AND (SELECT marshmallow_private.job_start_verdict(decision,status_at_check,review,outcome_status)='right' FROM pg_temp.lastlog('TC-I') g));

-- Tech Conversate Cx not automatic: an approval instead.
UPDATE cfg SET changed_at=(SELECT changed_at FROM marshmallow_private.job_start_config);
SELECT set_config('request.jwt.claim.sub','17400000-0000-4000-8000-000000000001',true);
SET LOCAL ROLE authenticated;
SELECT public.job_start_monitor(jsonb_build_object('action','configure','mode','on','reason','Contact stays manual this week',
  'expectedChangedAt',(SELECT changed_at FROM cfg),'autoTechConversate',false));
RESET ROLE;
SELECT pg_temp.claim(ARRAY['TC-L']);
SET LOCAL ROLE service_role;
SELECT pg_temp.check_result('Mode On (contact manual) check finishes',
  pg_temp.finish('TC-L','{"decision":"checked","reason":"Both talked.","tech_quote":"Talked to Lima","customer_quote":"Yes he called","blocked":false}'));
RESET ROLE;
SELECT pg_temp.check_result('On with Tech Conversate Cx not automatic: not moved, approval needed',
  (SELECT status='scheduled' AND status_source IS NULL FROM public.leads WHERE job_id='TC-L')
  AND pg_temp.q('TC-L')->>'decision'='conversation' AND NOT (pg_temp.q('TC-L')->>'applied')::boolean
  AND (SELECT bool_and(n.message LIKE '%Approval needed: check and move it to Tech Conversate Cx%') FROM public.notifications n
       JOIN public.leads l ON l.id=n.lead_id WHERE l.job_id='TC-L' AND n.kind='ai_conversate_suggestion'));

-- 7. Scorecard and safety -----------------------------------------------------------
SELECT set_config('request.jwt.claim.sub','17400000-0000-4000-8000-000000000001',true);
SET LOCAL ROLE authenticated;
CREATE TEMP TABLE card AS SELECT public.job_start_monitor('{"action":"scorecard","days":14}') AS v;
RESET ROLE;
SELECT pg_temp.check_result('Scorecard has a Tech Conversate Cx gate and counts the new decisions',
  (SELECT EXISTS (SELECT 1 FROM jsonb_array_elements(v->'gates') g WHERE g->>'rule'='tech_conversate_cx' AND NOT (g->>'ready')::boolean)
     AND EXISTS (SELECT 1 FROM jsonb_array_elements(v->'gates') g WHERE g->>'rule'='job_in_progress' AND g->>'needs' LIKE '%work started%')
     AND EXISTS (SELECT 1 FROM jsonb_array_elements(v->'by_decision') d WHERE d->>'decision'='conversation')
     AND EXISTS (SELECT 1 FROM jsonb_array_elements(v->'by_decision') d WHERE d->>'decision'='started')
   FROM card));
SELECT pg_temp.check_result('No AI move set Paid, Partial Paid or Cancelled; agreed schedules unchanged',
  NOT EXISTS (SELECT 1 FROM public.leads WHERE job_id LIKE 'TC-%' AND status_source='ai' AND status IN ('paid','partial_paid','cancelled'))
  AND (SELECT bool_and(scheduled_time_start=time '09:00' AND scheduled_time_end=time '11:00' AND customer_schedule_requirements='Agreed window')
       FROM public.leads WHERE job_id LIKE 'TC-%'));

SELECT name,result FROM checks ORDER BY name;
ROLLBACK;
