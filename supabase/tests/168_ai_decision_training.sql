-- WRITE-BASED, ISOLATED ONLY. Never run against the shared production project.
-- Covers 20261231001600_ai_decision_training.sql: every status and tag change is
-- recorded as a training example (human / ai / system), quick undos are marked,
-- shadow predictions are judged by the next human change, Admin-only monitor,
-- history backfill and the frozen exam.
BEGIN;
CREATE TEMP TABLE checks(name text,result text);
GRANT ALL ON checks TO authenticated,service_role;
CREATE FUNCTION pg_temp.check_result(label text,ok boolean) RETURNS void LANGUAGE sql AS $$
 INSERT INTO checks VALUES(label,CASE WHEN coalesce(ok,false) THEN 'PASS' ELSE 'FAIL' END);
$$;
CREATE FUNCTION pg_temp.as_user(u text) RETURNS void LANGUAGE sql AS $$ SELECT set_config('request.jwt.claim.sub',u,true); $$;

INSERT INTO auth.users(id) VALUES ('16800000-0000-4000-8000-00000000a001'),('16800000-0000-4000-8000-00000000b001');
INSERT INTO public.profiles(id,full_name) VALUES ('16800000-0000-4000-8000-00000000a001','Synthetic Admin'),('16800000-0000-4000-8000-00000000b001','Synthetic Processor');
INSERT INTO public.user_roles VALUES ('16800000-0000-4000-8000-00000000a001','admin'),('16800000-0000-4000-8000-00000000b001','processor');
INSERT INTO public.leads(id,job_id,customer_name,customer_phone,status,service_type,created_at) VALUES
 ('16800000-0000-4000-8000-0000000000a1','TR-A','Ann Synthetic','(555) 068-0001','pending_to_send','AC Repair',now()-interval '5 days'),
 ('16800000-0000-4000-8000-0000000000b1','TR-B','Ben Synthetic','(555) 068-0002','quote_updated','Plumbing',now()-interval '5 days');

-- Human status change and human tag change (as Admin).
SELECT pg_temp.as_user('16800000-0000-4000-8000-00000000a001');
SET LOCAL ROLE authenticated;
UPDATE public.leads SET status='quote_updated' WHERE job_id='TR-A';
UPDATE public.leads SET cs_tag='follow_up' WHERE job_id='TR-A';
RESET ROLE;
CREATE FUNCTION pg_temp.ex(job text,k text) RETURNS SETOF marshmallow_private.ai_decision_examples LANGUAGE sql AS $$
  SELECT e.* FROM marshmallow_private.ai_decision_examples e JOIN public.leads l ON l.id=e.lead_id WHERE l.job_id=job AND e.kind=k ORDER BY e.id;
$$;
SELECT pg_temp.check_result('Human status change recorded with role and prior state',
  (SELECT count(*)=1 AND bool_and(from_value='pending_to_send' AND to_value='quote_updated' AND source='human' AND actor_role='admin'
     AND lead_state->>'status'='pending_to_send' AND lead_state->>'service_type'='AC Repair' AND origin='live') FROM pg_temp.ex('TR-A','status')));
SELECT pg_temp.check_result('Human tag change recorded (was never logged before)',
  (SELECT count(*)=1 AND bool_and(from_value IS NULL AND to_value='follow_up' AND source='human' AND lead_state->>'status'='quote_updated') FROM pg_temp.ex('TR-A','tag')));
SELECT pg_temp.check_result('Snapshot holds no name or phone',
  (SELECT bool_and(NOT (lead_state::text ILIKE '%Synthetic%' OR lead_state::text LIKE '%555%')) FROM marshmallow_private.ai_decision_examples));

-- AI tag change and a system (no signed-in user) change.
SELECT set_config('marshmallow.cs_tag_source','ai',true);
UPDATE public.leads SET cs_tag='confirmed' WHERE job_id='TR-B';
SELECT set_config('marshmallow.cs_tag_source','',true);
SELECT pg_temp.as_user('');
UPDATE public.leads SET status='quote_sent_waiting' WHERE job_id='TR-B';
SELECT pg_temp.check_result('AI tag change marked ai',(SELECT bool_and(source='ai') FROM pg_temp.ex('TR-B','tag')));
SELECT pg_temp.check_result('Change without a user marked system',(SELECT bool_and(source='system') FROM pg_temp.ex('TR-B','status')));

-- A quick undo marks the earlier example as a mistake.
SELECT pg_temp.as_user('16800000-0000-4000-8000-00000000a001');
SET LOCAL ROLE authenticated;
UPDATE public.leads SET status='pending_to_send' WHERE job_id='TR-A';
RESET ROLE;
SELECT pg_temp.check_result('Undo within 48h marks the first change reverted',
  (SELECT reverted_at IS NOT NULL FROM pg_temp.ex('TR-A','status') WHERE to_value='quote_updated'));
SELECT pg_temp.check_result('The undo itself is not reverted',
  (SELECT reverted_at IS NULL FROM pg_temp.ex('TR-A','status') WHERE to_value='pending_to_send'));

-- Shadow predictions: service_role only, must start from the lead's current value.
SELECT pg_temp.check_result('Signed-in users cannot write predictions',
  NOT has_function_privilege('authenticated','public.record_ai_shadow_prediction(jsonb)','EXECUTE'));
SET LOCAL ROLE service_role;
SELECT pg_temp.check_result('Prediction recorded',public.record_ai_shadow_prediction(
  '{"lead_id":"16800000-0000-4000-8000-0000000000a1","kind":"status","from":"pending_to_send","to":"quote_updated","confidence":90,"evidence":{"quotes":["Sent the quote"]},"model":"test"}') > 0);
SELECT pg_temp.check_result('Second prediction recorded',public.record_ai_shadow_prediction(
  '{"lead_id":"16800000-0000-4000-8000-0000000000b1","kind":"status","from":"quote_sent_waiting","to":"waiting_customer_response","confidence":70}') > 0);
DO $$ BEGIN
  PERFORM public.record_ai_shadow_prediction('{"lead_id":"16800000-0000-4000-8000-0000000000a1","kind":"status","from":"scheduled","to":"job_in_progress","confidence":90}');
  INSERT INTO checks VALUES('Stale prediction refused','FAIL');
EXCEPTION WHEN sqlstate 'PT409' THEN INSERT INTO checks VALUES('Stale prediction refused','PASS'); END $$;
RESET ROLE;
SELECT pg_temp.as_user('16800000-0000-4000-8000-00000000a001');
SET LOCAL ROLE authenticated;
UPDATE public.leads SET status='quote_updated' WHERE job_id='TR-A';
UPDATE public.leads SET status='scheduled' WHERE job_id='TR-B';
RESET ROLE;
SELECT pg_temp.check_result('Human did what AI predicted: match',
  (SELECT verdict='match' AND example_id IS NOT NULL FROM marshmallow_private.ai_shadow_predictions WHERE predicted_to='quote_updated'));
SELECT pg_temp.check_result('Human did something else: mismatch',
  (SELECT verdict='mismatch' FROM marshmallow_private.ai_shadow_predictions WHERE predicted_to='waiting_customer_response'));
SELECT pg_temp.check_result('No lead was changed by a prediction',
  (SELECT status='scheduled' FROM public.leads WHERE job_id='TR-B'));

-- Recording off: nothing recorded, the lead change still saves.
UPDATE marshmallow_private.ai_training_config SET recording=false;
SET LOCAL ROLE authenticated;
UPDATE public.leads SET status='payment_pending' WHERE job_id='TR-B';
RESET ROLE;
SELECT pg_temp.check_result('Recording off: change saved, not recorded',
  (SELECT status='payment_pending' FROM public.leads WHERE job_id='TR-B')
  AND NOT EXISTS(SELECT 1 FROM pg_temp.ex('TR-B','status') WHERE to_value='payment_pending'));
UPDATE marshmallow_private.ai_training_config SET recording=true;

-- Monitor: Admin only.
SELECT pg_temp.as_user('16800000-0000-4000-8000-00000000b001');
SET LOCAL ROLE authenticated;
DO $$ BEGIN
  PERFORM public.ai_training_monitor('{"action":"status"}');
  INSERT INTO checks VALUES('Processor refused','FAIL');
EXCEPTION WHEN insufficient_privilege THEN INSERT INTO checks VALUES('Processor refused','PASS'); END $$;
RESET ROLE;

-- History backfill: only entries from before recording started; bad JSON ignored.
INSERT INTO public.activity_logs(id,user_id,user_name,action,target_type,target_id,details,created_at) VALUES
 ('16800000-0000-4000-8000-000000000c01','16800000-0000-4000-8000-00000000a001','A','status_changed','lead','16800000-0000-4000-8000-0000000000b1',
   '{"status_from":"quote_updated","status_to":"quote_sent_need_follow_up"}',now()-interval '20 days'),
 ('16800000-0000-4000-8000-000000000c02','16800000-0000-4000-8000-00000000a001','A','status_changed','lead','16800000-0000-4000-8000-0000000000b1',
   '{"status_from":"quote_sent_need_follow_up","status_to":"quote_updated"}',now()-interval '20 days'+interval '2 hours'),
 ('16800000-0000-4000-8000-000000000c03','16800000-0000-4000-8000-00000000a001','A','status_changed','lead','16800000-0000-4000-8000-0000000000a1',
   '{"status_from":"pending_to_send","status_to":"quote_updated"}',now()-interval '10 days'),
 ('16800000-0000-4000-8000-000000000c04',NULL,'A','status_changed','lead','16800000-0000-4000-8000-0000000000a1','not json',now()-interval '10 days'),
 ('16800000-0000-4000-8000-000000000c05','16800000-0000-4000-8000-00000000a001','A','status_changed','lead','16800000-0000-4000-8000-0000000000a1',
   '{"status_from":"quote_updated","status_to":"scheduled"}',now()+interval '1 hour');
UPDATE marshmallow_private.ai_training_config SET installed_at=now();
SELECT pg_temp.as_user('16800000-0000-4000-8000-00000000a001');
SET LOCAL ROLE authenticated;
CREATE TEMP TABLE out(name text,value jsonb);
GRANT ALL ON out TO authenticated;
INSERT INTO out VALUES('backfill',public.ai_training_monitor('{"action":"backfill"}'));
INSERT INTO out VALUES('again',public.ai_training_monitor('{"action":"backfill"}'));
INSERT INTO out VALUES('exam',public.ai_training_monitor('{"action":"freeze_exam","perRule":1}'));
INSERT INTO out VALUES('exam2',public.ai_training_monitor('{"action":"freeze_exam","perRule":1}'));
INSERT INTO out VALUES('status',public.ai_training_monitor('{"action":"status"}'));
DO $$ BEGIN
  PERFORM public.ai_training_monitor(jsonb_build_object('action','configure','recording',false,'reason','short',
    'expectedChangedAt',(SELECT value->>'changed_at' FROM out WHERE name='status')));
  INSERT INTO checks VALUES('Configure needs a reason','FAIL');
EXCEPTION WHEN sqlstate '22023' THEN INSERT INTO checks VALUES('Configure needs a reason','PASS'); END $$;
INSERT INTO out VALUES('configure',public.ai_training_monitor(jsonb_build_object('action','configure','recording',false,
  'reason','Pausing for the holiday week','expectedChangedAt',(SELECT value->>'changed_at' FROM out WHERE name='status'))));
RESET ROLE;
SELECT pg_temp.check_result('Backfill adds the 3 valid past changes',(SELECT (value->>'added')::int=3 FROM out WHERE name='backfill'));
SELECT pg_temp.check_result('Backfill again adds nothing',(SELECT (value->>'added')::int=0 FROM out WHERE name='again'));
SELECT pg_temp.check_result('Past undo pair marked reverted',
  (SELECT reverted_at IS NOT NULL FROM marshmallow_private.ai_decision_examples WHERE history_log_id='16800000-0000-4000-8000-000000000c01'));
SELECT pg_temp.check_result('Exam: one per rule from settled human examples',
  (SELECT (value->>'added')::int=2 FROM out WHERE name='exam') AND (SELECT (value->>'added')::int=0 FROM out WHERE name='exam2'));
SELECT pg_temp.check_result('Exam never holds a reverted example',
  NOT EXISTS(SELECT 1 FROM marshmallow_private.ai_eval_set s JOIN marshmallow_private.ai_decision_examples e ON e.id=s.example_id WHERE e.reverted_at IS NOT NULL));
SELECT pg_temp.check_result('Status shows tag and status totals and the shadow scorecard',
  (SELECT jsonb_array_length(value->'totals')>=4 AND (value->>'exam_size')::int=2
     AND (SELECT bool_or((x->>'match')::int=1) FROM jsonb_array_elements(value->'shadow') x)
     AND (SELECT bool_or(x->>'kind'='tag') FROM jsonb_array_elements(value->'top') x) FROM out WHERE name='status'));
SELECT pg_temp.check_result('Recording switched off with an audit entry',
  (SELECT NOT recording FROM marshmallow_private.ai_training_config)
  AND EXISTS(SELECT 1 FROM public.activity_logs WHERE action='ai_training_configure' AND details LIKE 'Recording off: Pausing%'));

SELECT name,result FROM checks;
ROLLBACK;
