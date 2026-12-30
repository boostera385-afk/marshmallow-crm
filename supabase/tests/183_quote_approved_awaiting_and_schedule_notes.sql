-- WRITE-BASED, ISOLATED ONLY. Real triggers, RLS and grants, synthetic fixtures, rollback.
-- Never run against the shared production project.
-- Covers 20261231003400_quote_approved_awaiting_status and 20261231003500_new_schedule_tag_notes.
-- Run: node scripts/test-schedule-notes-db.mjs <PGlite directory>
BEGIN;
CREATE TEMP TABLE checks(name text,result text);
GRANT ALL ON checks TO authenticated,anon,service_role;
CREATE FUNCTION pg_temp.check_result(label text,ok boolean) RETURNS void LANGUAGE sql AS $$
 INSERT INTO checks VALUES(label,CASE WHEN ok THEN 'PASS' ELSE 'FAIL' END);
$$;
CREATE FUNCTION pg_temp.check_error(label text,statement text,code text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN EXECUTE statement; PERFORM pg_temp.check_result(label,false);
EXCEPTION WHEN OTHERS THEN PERFORM pg_temp.check_result(label,sqlstate=code); END $$;
CREATE FUNCTION pg_temp.note_updates(new_note text) RETURNS integer LANGUAGE plpgsql AS $$
DECLARE n integer; BEGIN UPDATE public.lead_new_schedule_notes SET note=new_note; GET DIAGNOSTICS n=ROW_COUNT; RETURN n; END $$;
CREATE FUNCTION pg_temp.as_user(n integer) RETURNS void LANGUAGE sql AS $$
 SELECT set_config('request.jwt.claim.sub','18300000-0000-4000-8000-'||lpad(n::text,12,'0'),true);
$$;
INSERT INTO auth.users(id) SELECT ('18300000-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid FROM generate_series(1,7) n;
INSERT INTO public.profiles(id,full_name) SELECT id,'User '||right(id::text,1) FROM auth.users WHERE id::text LIKE '18300000-%';
INSERT INTO public.user_roles(user_id,role) SELECT ('18300000-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid,r::public.app_role
 FROM (VALUES(1,'admin'),(2,'processor'),(3,'customer_service'),(4,'customer_service'),(5,'cs_admin'),(6,'opr'),(7,'opr_admin')) v(n,r);
-- User 3 is the lead's CS, user 4 an unrelated CS. Operators are given the lead here
-- (created_by / assigned) to prove the notes stay closed to them even then.
INSERT INTO public.leads(id,job_id,customer_name,status,created_by,assigned_cs,customer_schedule_requirements)
 VALUES('18300000-0000-4000-8000-000000000010','NOTE-1','Synthetic','need_tech','18300000-0000-4000-8000-000000000003',NULL,'Fri 9am'),
 ('18300000-0000-4000-8000-000000000011','NOTE-OPR','Synthetic','urgent_job','18300000-0000-4000-8000-000000000006','18300000-0000-4000-8000-000000000007',NULL);

-- Copilot status list
SELECT pg_temp.check_result('Copilot lists the new status once, and keeps the other 26',
 (SELECT count(*)=27 AND count(*) FILTER(WHERE s='quote_approved_awaiting')=1 AND count(DISTINCT s)=27 FROM unnest(public.copilot_visible_statuses()) s));

-- A person sets the tag
SELECT pg_temp.as_user(3);
UPDATE public.leads SET cs_tag='waiting_schedule_confirmation' WHERE job_id='NOTE-1';
SELECT pg_temp.check_result('Other tags create no notes',NOT EXISTS(SELECT 1 FROM public.lead_new_schedule_notes));
CREATE TEMP TABLE before_tag AS SELECT to_jsonb(l)-'cs_tag' v FROM public.leads l WHERE job_id='NOTE-1';
UPDATE public.leads SET cs_tag='confirmation_sent' WHERE job_id='NOTE-1';
SELECT pg_temp.check_result('Manual tag records who, when and the earlier requirement',(SELECT source='person' AND set_by_name='User 3'
 AND set_by='18300000-0000-4000-8000-000000000003' AND set_at=now() AND requirement_at_set='Fri 9am' AND note IS NULL FROM public.lead_new_schedule_notes));
SELECT pg_temp.check_result('Recording it changes nothing else on the lead',(SELECT to_jsonb(l)-'cs_tag'=b.v FROM public.leads l,before_tag b WHERE job_id='NOTE-1'));
UPDATE public.leads SET cs_tag='confirmation_sent' WHERE job_id='NOTE-OPR';

-- Who can write the note
SET LOCAL ROLE authenticated;
SELECT pg_temp.check_result('Lead CS writes the note',pg_temp.note_updates('  After 5 PM ')=1);
SELECT pg_temp.check_result('Author and time are stamped by the database',(SELECT note='After 5 PM' AND note_by_name='User 3' AND note_at=now() FROM public.lead_new_schedule_notes));
SELECT pg_temp.check_error('Browser cannot fake who set the tag',$q$UPDATE public.lead_new_schedule_notes SET set_by_name='Someone'$q$,'42501');
SELECT pg_temp.check_error('Browser cannot fake the AI reading',$q$UPDATE public.lead_new_schedule_notes SET requested_schedule='x'$q$,'42501');
SELECT pg_temp.check_error('Browser cannot insert a row',$q$INSERT INTO public.lead_new_schedule_notes(lead_id,source) VALUES('18300000-0000-4000-8000-000000000010','ai')$q$,'42501');
SELECT pg_temp.check_error('Browser cannot delete a row','DELETE FROM public.lead_new_schedule_notes','42501');
SELECT pg_temp.check_error('An over-long note is refused',$q$SELECT pg_temp.note_updates(repeat('x',501))$q$,'23514');

-- Who can read: 1 admin and 2 processor see both leads, 3 and 5 as lead RLS allows, others nothing
SELECT pg_temp.as_user(4);
SELECT pg_temp.check_result('Unrelated CS reads and writes nothing',(SELECT count(*)=0 FROM public.lead_new_schedule_notes) AND pg_temp.note_updates('x')=0);
SELECT pg_temp.as_user(6);
SELECT pg_temp.check_result('Operator reads and writes nothing, even on a lead they can read',EXISTS(SELECT 1 FROM public.leads WHERE job_id='NOTE-OPR')
 AND (SELECT count(*)=0 FROM public.lead_new_schedule_notes) AND pg_temp.note_updates('x')=0);
SELECT pg_temp.as_user(7);
SELECT pg_temp.check_result('OPR Admin reads and writes nothing, even on a lead they can read',EXISTS(SELECT 1 FROM public.leads WHERE job_id='NOTE-OPR')
 AND (SELECT count(*)=0 FROM public.lead_new_schedule_notes) AND pg_temp.note_updates('x')=0);
SELECT pg_temp.as_user(2);
SELECT pg_temp.check_result('Processor reads but cannot write',(SELECT count(*)=2 FROM public.lead_new_schedule_notes) AND pg_temp.note_updates('x')=0);
SELECT pg_temp.as_user(5);
SELECT pg_temp.check_result('CS Admin reads and writes',(SELECT count(*)=2 FROM public.lead_new_schedule_notes) AND pg_temp.note_updates('From CS Admin')=2);
SELECT pg_temp.as_user(1);
SELECT pg_temp.check_result('Admin reads and writes',(SELECT count(*)=2 FROM public.lead_new_schedule_notes) AND pg_temp.note_updates('  ')=2);
SELECT pg_temp.check_result('Clearing a note clears its author',(SELECT bool_and(note IS NULL AND note_by_name IS NULL AND note_at IS NULL) FROM public.lead_new_schedule_notes));
SELECT pg_temp.note_updates('Old note');
RESET ROLE;
SET LOCAL ROLE anon;
SELECT pg_temp.check_error('anon has no access','SELECT 1 FROM public.lead_new_schedule_notes','42501');
RESET ROLE;

-- Saving the same tag again keeps the notes; taking it off closes writes (only the other lead's row is updated); setting it again starts fresh
SELECT pg_temp.as_user(5);
UPDATE public.leads SET cs_tag='confirmation_sent' WHERE job_id='NOTE-1';
SELECT pg_temp.check_result('An unchanged tag keeps its notes',(SELECT note='Old note' AND set_by_name='User 3' FROM public.lead_new_schedule_notes WHERE lead_id='18300000-0000-4000-8000-000000000010'));
UPDATE public.leads SET cs_tag=NULL WHERE job_id='NOTE-1';
SET LOCAL ROLE authenticated;
SELECT pg_temp.check_result('No note is written once the tag is gone',pg_temp.note_updates('late')=1);
RESET ROLE;
UPDATE public.leads SET customer_schedule_requirements='Sat 10am',cs_tag='confirmation_sent' WHERE job_id='NOTE-1';
SELECT pg_temp.check_result('A new request starts with no old note',(SELECT note IS NULL AND note_by IS NULL AND set_by_name='User 5' AND requirement_at_set='Fri 9am'
 FROM public.lead_new_schedule_notes WHERE lead_id='18300000-0000-4000-8000-000000000010'));
DELETE FROM public.leads WHERE job_id='NOTE-1';
SELECT pg_temp.check_result('Deleting a lead deletes its notes',NOT EXISTS(SELECT 1 FROM public.lead_new_schedule_notes WHERE lead_id='18300000-0000-4000-8000-000000000010'));
SELECT name,result FROM checks;
ROLLBACK;
