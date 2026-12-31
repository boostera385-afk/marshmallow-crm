-- Isolated, write-based verification of 20261231003700. Never run against production.
BEGIN;
CREATE TEMP TABLE checks(name text, result text);
CREATE FUNCTION pg_temp.check_result(label text, ok boolean) RETURNS void LANGUAGE sql AS $$
  INSERT INTO checks VALUES (label, CASE WHEN coalesce(ok,false) THEN 'PASS' ELSE 'FAIL' END);
$$;
INSERT INTO public.leads(id,job_id,customer_name,customer_phone,status,tech_name,tech_number,scheduled_date,scheduled_time_start,scheduled_time_end,customer_schedule_requirements,created_at)
SELECT ('18700000-0000-4000-8000-0000000000a'||n)::uuid,'QUIET-'||n,'Synthetic '||n,'+1555087010'||n,
 'scheduled','Synthetic technician','+15550870001',(now() AT TIME ZONE 'America/New_York')::date-1,time '09:00',time '11:00','Agreed',now()-interval '3 days'
FROM generate_series(1,3) n;
INSERT INTO public.quo_conversations(id,customer_number,number_id,last_message_time)
SELECT ('18700000-0000-4000-8000-0000000000b'||n)::uuid,'+1555087010'||n,'18700000-0000-4000-8000-000000000099',now()-interval '1 hour'
FROM generate_series(1,3) n;
CREATE FUNCTION pg_temp.q(n integer) RETURNS marshmallow_private.job_start_queue LANGUAGE sql AS $$
  SELECT q FROM marshmallow_private.job_start_queue q WHERE q.lead_id=('18700000-0000-4000-8000-0000000000a'||n)::uuid;
$$;

SELECT marshmallow_private.job_start_refresh_queue('America/New_York');
SELECT pg_temp.check_result('The first check of a job is due at once', (pg_temp.q(1)).state='pending' AND (pg_temp.q(1)).available_at<=now());

UPDATE marshmallow_private.job_start_queue SET state='checked' WHERE lead_id::text LIKE '18700000-%';
UPDATE public.quo_conversations SET last_message_time=now()-interval '2 minutes' WHERE id='18700000-0000-4000-8000-0000000000b1';
UPDATE public.quo_conversations SET last_message_time=now()-interval '15 minutes' WHERE id='18700000-0000-4000-8000-0000000000b2';
SELECT marshmallow_private.job_start_refresh_queue('America/New_York');
SELECT pg_temp.check_result('A new message is read 10 minutes after it arrived',
  (pg_temp.q(1)).state='pending' AND (pg_temp.q(1)).available_at=now()+interval '8 minutes');
SELECT pg_temp.check_result('A message older than 10 minutes is due at once',
  (pg_temp.q(2)).state='pending' AND (pg_temp.q(2)).available_at=now());
SELECT pg_temp.check_result('A chat without new messages is not queued', (pg_temp.q(3)).state='checked');

UPDATE public.quo_conversations SET last_message_time=now() WHERE id='18700000-0000-4000-8000-0000000000b1';
SELECT marshmallow_private.job_start_refresh_queue('America/New_York');
SELECT pg_temp.check_result('More messages join the same check and do not move its time',
  (pg_temp.q(1)).available_at=now()+interval '8 minutes');
SELECT name,result FROM checks ORDER BY name;
ROLLBACK;
