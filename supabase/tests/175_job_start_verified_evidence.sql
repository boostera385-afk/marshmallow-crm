-- Isolated, write-based verification. Never run this file against production.
BEGIN;
CREATE TEMP TABLE checks(name text, result text);
GRANT ALL ON checks TO authenticated, service_role;
CREATE FUNCTION pg_temp.check_result(label text, ok boolean) RETURNS void LANGUAGE sql AS $$
  INSERT INTO checks VALUES (label, CASE WHEN coalesce(ok,false) THEN 'PASS' ELSE 'FAIL' END);
$$;
CREATE FUNCTION pg_temp.check_error(label text, statement text, code text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  EXECUTE statement;
  PERFORM pg_temp.check_result(label,false);
EXCEPTION WHEN OTHERS THEN
  PERFORM pg_temp.check_result(label,SQLSTATE=code);
END $$;

INSERT INTO auth.users(id,email) VALUES
 ('17500000-0000-4000-8000-000000000001','review-admin@example.invalid'),
 ('17500000-0000-4000-8000-000000000002','review-processor@example.invalid'),
 ('17500000-0000-4000-8000-000000000003','review-cs@example.invalid');
INSERT INTO public.profiles(id,full_name)
  SELECT id,split_part(email,'@',1) FROM auth.users WHERE id::text LIKE '17500000-%';
INSERT INTO public.user_roles(user_id,role) VALUES
 ('17500000-0000-4000-8000-000000000001','admin'),
 ('17500000-0000-4000-8000-000000000002','processor'),
 ('17500000-0000-4000-8000-000000000003','customer_service');
UPDATE marshmallow_private.job_start_config
  SET approver_ids=ARRAY['17500000-0000-4000-8000-000000000002'::uuid] WHERE id;

INSERT INTO public.leads(id,job_id,customer_name,customer_phone,status,tech_name,tech_number,scheduled_date,scheduled_time_start,scheduled_time_end,customer_schedule_requirements,created_at)
SELECT ('17500000-0000-4000-8000-0000000000a'||n)::uuid,'REVIEW-'||n,'Synthetic '||n,'+1555075010'||n,
 'scheduled','Synthetic technician','+15550750001',(now() AT TIME ZONE 'America/New_York')::date-1,time '09:00',time '11:00','Agreed',now()-interval '3 days'
FROM generate_series(1,4) n;
INSERT INTO public.quo_conversations(id,customer_number,number_id,last_message_time)
SELECT ('17500000-0000-4000-8000-0000000000b'||n)::uuid,'+1555075010'||n,'17500000-0000-4000-8000-000000000099',now()-interval '30 minutes'
FROM generate_series(1,4) n;
INSERT INTO public.quo_messages(id,conversation_id,quo_message_id,sender,direction,text,message_time)
SELECT ('17500000-0000-4000-8000-0000000000c'||n)::uuid,('17500000-0000-4000-8000-0000000000b'||n)::uuid,
 'verified-progress-'||n,'customer','inbound','Yes he is almost done',now()-interval '60 minutes' FROM generate_series(1,4) n;

CREATE TEMP TABLE inputs(job text PRIMARY KEY, value jsonb);
GRANT ALL ON inputs TO authenticated,service_role;
CREATE FUNCTION pg_temp.claim(upto integer) RETURNS void LANGUAGE plpgsql AS $$
DECLARE batch jsonb;
BEGIN
  SET LOCAL ROLE service_role;
  SELECT public.claim_job_start_checks() INTO batch;
  RESET ROLE;
  INSERT INTO inputs SELECT item->>'job_id', jsonb_build_object(
    'lead_id',item->>'lead_id','lease',item->>'lease','generation',item->'generation',
    'config_changed_at',batch->>'config_changed_at','job_context',item->>'job_context',
    'result',jsonb_build_object('decision','checked','rules_version',4,'started_side','customer','started_quote',m.text,
      'evidence',jsonb_build_object('work_started',jsonb_build_object('quote',m.text,'at',m.message_time,'message_id',m.id,'side','customer','via','text'))))
  FROM jsonb_array_elements(batch->'rows') item
  JOIN public.quo_messages m ON m.quo_message_id = 'verified-progress-' || right(item->>'job_id',1)
  WHERE item->>'job_id' LIKE 'REVIEW-%' AND right(item->>'job_id',1)::integer <= upto
  ON CONFLICT (job) DO UPDATE SET value=excluded.value;
END $$;

SELECT pg_temp.check_result('Near completion supports progress, never a finished job',
  marshmallow_private.job_start_started_wording('Yes he is almost done')
  AND NOT marshmallow_private.job_start_started_wording('He will be almost done later')
  AND NOT marshmallow_private.job_start_completed_wording('Yes he is almost done'));
SELECT pg_temp.claim(4);
SELECT pg_temp.check_result('Claim includes all four appointment snapshots', (SELECT count(*)=4 AND bool_and(value->>'job_context' IS NOT NULL) FROM inputs));

SET LOCAL ROLE service_role;
SELECT pg_temp.check_result('Trial accepts the exact evidence',
  public.finish_job_start_check((SELECT value FROM inputs WHERE job='REVIEW-1')));
SELECT pg_temp.check_result('Wrong message ID is saved as no verified progress',
  public.finish_job_start_check((SELECT jsonb_set(value,'{result,evidence,work_started,message_id}',
    '"17500000-0000-4000-8000-0000000000c1"'::jsonb) FROM inputs WHERE job='REVIEW-2')));
SELECT pg_temp.check_result('A third job can get a separate approval',public.finish_job_start_check((SELECT value FROM inputs WHERE job='REVIEW-3')));
RESET ROLE;
SELECT pg_temp.check_result('Trial preserved the scheduled lead; saved the evidence and bound the alert',
  (SELECT status='scheduled' FROM public.leads WHERE job_id='REVIEW-1')
  AND EXISTS (SELECT 1 FROM public.notifications n JOIN marshmallow_private.job_start_check_log g ON g.review_token=n.entity_id
    WHERE n.lead_id='17500000-0000-4000-8000-0000000000a1' AND n.kind='ai_job_suggestion' AND g.decision='started'
      AND g.evidence#>>'{work_started,message_id}'='17500000-0000-4000-8000-0000000000c1'));
SELECT pg_temp.check_result('A different job cannot borrow the same words from another customer',
  (SELECT decision='not_yet' AND started_quote IS NULL FROM marshmallow_private.job_start_check_log
    WHERE lead_id='17500000-0000-4000-8000-0000000000a2'));

UPDATE public.leads SET scheduled_time_start=time '08:00' WHERE job_id IN ('REVIEW-3','REVIEW-4');
SET LOCAL ROLE service_role;
SELECT pg_temp.check_result('A reschedule invalidates the in-flight result',
  NOT public.finish_job_start_check((SELECT value FROM inputs WHERE job='REVIEW-4')));
RESET ROLE;
SELECT pg_temp.check_result('The prior approval was resolved and the job was queued for a new schedule check',
  (SELECT state='pending' FROM marshmallow_private.job_start_queue WHERE lead_id='17500000-0000-4000-8000-0000000000a3')
  AND NOT EXISTS (SELECT 1 FROM public.notifications WHERE lead_id='17500000-0000-4000-8000-0000000000a3' AND kind='ai_job_suggestion' AND resolved_at IS NULL));

CREATE TEMP TABLE current_check(token uuid, alert uuid);
INSERT INTO current_check
  SELECT entity_id,id FROM public.notifications WHERE user_id='17500000-0000-4000-8000-000000000002'
    AND lead_id='17500000-0000-4000-8000-0000000000a1' AND kind='ai_job_suggestion';
GRANT SELECT ON current_check TO authenticated;
SELECT set_config('request.jwt.claim.sub','17500000-0000-4000-8000-000000000003',true);
SET LOCAL ROLE authenticated;
SELECT pg_temp.check_error('Excluded CS role cannot approve a current token',
  $q$SELECT public.job_start_monitor(jsonb_build_object('action','accept','leadId','17500000-0000-4000-8000-0000000000a1','reviewToken',token)) FROM current_check$q$,'42501');
RESET ROLE;
SELECT set_config('request.jwt.claim.sub','17500000-0000-4000-8000-000000000002',true);
SET LOCAL ROLE authenticated;
SELECT pg_temp.check_error('The exact token is mandatory, not just the right status',
  $q$SELECT public.job_start_monitor('{"action":"accept","leadId":"17500000-0000-4000-8000-0000000000a1","to":"job_in_progress"}')$q$,'PT409');
SELECT pg_temp.check_error('Stale rejection cannot reject a newer check',
  $q$SELECT public.job_start_monitor('{"action":"reject","leadId":"17500000-0000-4000-8000-0000000000a1","reviewToken":"00000000-0000-0000-0000-000000000001"}')$q$,'PT409');
SELECT public.workflow_notifications(jsonb_build_object('action','read','ids',jsonb_build_array(alert))) FROM current_check;
SELECT pg_temp.check_result('Previously read notification remains pending until the work is reviewed',
  EXISTS (SELECT 1 FROM jsonb_array_elements(public.workflow_notifications('{"action":"list"}')->'rows') row
    JOIN current_check c ON c.alert::text=row->>'id' WHERE row->>'ai_resolution'='pending'));
SELECT pg_temp.check_result('The same token accepts the Trial move',
  (SELECT (public.job_start_monitor(jsonb_build_object('action','accept','leadId','17500000-0000-4000-8000-0000000000a1','to','job_in_progress','reviewToken',token))->>'saved')::boolean FROM current_check));
SELECT pg_temp.check_result('Accept resolves a previously read alert and history shows Approved',
  EXISTS (SELECT 1 FROM jsonb_array_elements(public.workflow_notifications('{"action":"list"}')->'rows') row
    JOIN current_check c ON c.alert::text=row->>'id' WHERE row->>'ai_resolution'='approved'));
SELECT pg_temp.check_error('Processor cannot enter an independent accuracy verdict',
  $q$SELECT public.job_start_monitor(jsonb_build_object('action','audit','leadId','17500000-0000-4000-8000-0000000000a1',
    'reviewToken',token,'verdict','right','auditTarget','job_in_progress','note','Evidence is from the customer')) FROM current_check$q$,'42501');
RESET ROLE;
SELECT pg_temp.check_result('Manual approval never sets the AI marker or changes the promised time',
  (SELECT status='job_in_progress' AND status_source IS NULL AND scheduled_time_start=time '09:00'
    AND scheduled_time_end=time '11:00' AND customer_schedule_requirements='Agreed' FROM public.leads WHERE job_id='REVIEW-1'));

SELECT set_config('request.jwt.claim.sub','17500000-0000-4000-8000-000000000001',true);
SET LOCAL ROLE authenticated;
SELECT pg_temp.check_result('An acceptance alone does not count as independent accuracy',
  (SELECT (i->>'right_n')::integer=0 FROM jsonb_array_elements(public.job_start_monitor('{"action":"scorecard"}')->'independent') i WHERE i->>'rule'='job_in_progress'));
SELECT public.job_start_monitor(jsonb_build_object('action','audit','leadId','17500000-0000-4000-8000-0000000000a1',
  'reviewToken',token,'verdict','right','auditTarget','job_in_progress','note','Evidence is from the customer')) FROM current_check;
SELECT pg_temp.check_result('Admin accuracy review is counted separately',
  (SELECT (i->>'right_n')::integer=1 FROM jsonb_array_elements(public.job_start_monitor('{"action":"scorecard"}')->'independent') i WHERE i->>'rule'='job_in_progress'));
SELECT public.job_start_monitor(jsonb_build_object('action','configure','mode','on',
  'reason','Isolated test of the existing Admin automatic switch','autoJobInProgress',true,'autoPaymentPending',false,
  'autoTechConversate',false,'expectedChangedAt',public.job_start_monitor('{"action":"status"}')->>'changed_at'));
RESET ROLE;
SELECT pg_temp.claim(4);
SET LOCAL ROLE service_role;
SELECT pg_temp.check_result('On accepts the verified progress check', public.finish_job_start_check((SELECT value FROM inputs WHERE job='REVIEW-3')));
RESET ROLE;
SELECT pg_temp.check_result('Only the checked automatic move applies after the Admin enables On',
  (SELECT status='job_in_progress' AND status_source='ai' AND scheduled_time_start=time '08:00' FROM public.leads WHERE job_id='REVIEW-3')
  AND (SELECT mode='on' AND auto_job_in_progress AND NOT auto_payment_pending AND NOT auto_tech_conversate FROM marshmallow_private.job_start_config));
SELECT name,result FROM checks ORDER BY name;
ROLLBACK;
