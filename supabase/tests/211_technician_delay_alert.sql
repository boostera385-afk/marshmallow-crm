-- WRITE-BASED, disposable fixture only; never run on shared production.
-- Behavioral checks for 20261231004500_technician_delay_alert.sql.
-- Users: 1 Admin, 2 Processor, 3 CS, 4 CS Admin, 5 OPR, 6 OPR Admin. Synthetic records.
BEGIN;
CREATE TEMP TABLE checks(n serial, name text, result text);
GRANT ALL ON checks, checks_n_seq TO authenticated, service_role;
CREATE FUNCTION pg_temp.ok(label text, pass boolean) RETURNS void LANGUAGE sql AS $$
  INSERT INTO checks(name, result) VALUES (label, CASE WHEN coalesce(pass, false) THEN 'PASS' ELSE 'FAIL' END) $$;
CREATE FUNCTION pg_temp.fails(label text, statement text, code text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN EXECUTE statement; PERFORM pg_temp.ok(label, false);
EXCEPTION WHEN OTHERS THEN PERFORM pg_temp.ok(label, SQLSTATE = code); END $$;
CREATE FUNCTION pg_temp.u(n int) RETURNS void LANGUAGE sql AS $$
  SELECT set_config('request.jwt.claim.sub', CASE WHEN n = 0 THEN '' ELSE '20000000-0000-4000-8000-' || lpad(n::text, 12, '0') END, true) $$;
CREATE FUNCTION pg_temp.lead(n int) RETURNS uuid LANGUAGE sql IMMUTABLE AS $$ SELECT ('d1000000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid $$;
CREATE FUNCTION pg_temp.mode(m text) RETURNS void LANGUAGE sql AS $$ UPDATE marshmallow_private.delay_alert_config SET mode = m $$;
CREATE FUNCTION pg_temp.calls() RETURNS bigint LANGUAGE sql AS $$ SELECT count(*) FROM net.calls WHERE url LIKE '%/functions/v1/technician-delay-alert' $$;
-- Job n: customer 555020000n, technician 555030000n, a chat for each, appointment today from 00:00 (started).
CREATE FUNCTION pg_temp.job(n int, job_status text DEFAULT 'scheduled') RETURNS void LANGUAGE plpgsql AS $$
DECLARE today date := (now() AT TIME ZONE 'America/New_York')::date;
BEGIN
  INSERT INTO public.leads (id, status, customer_phone, created_at, job_id, customer_name, address, tech_name, tech_number, tech_series_number, scheduled_date, scheduled_time_start, scheduled_time_end)
  VALUES (pg_temp.lead(n), job_status, '(555) 020-' || lpad(n::text, 4, '0'), now() - interval '2 days', 'DELAY-' || n, 'Mark ' || n,
    '123 Street, City, NY 10001', 'Sam Tech', '555-030-' || lpad(n::text, 4, '0'), 1, today, '00:00', '00:01');
  INSERT INTO public.quo_conversations (id, quo_conversation_id, linked_lead_id, customer_number, number_id, last_message_at) VALUES
    (('e1000000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid, 'CX' || n, NULL, '+1555020' || lpad(n::text, 4, '0'), NULL, now()),
    (('e2000000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid, 'TX' || n, NULL, '+1555030' || lpad(n::text, 4, '0'), 'f0000000-0000-4000-8000-000000000001', now());
END $$;
CREATE FUNCTION pg_temp.say(n int, body text, ago interval DEFAULT '0', who text DEFAULT 'customer', side text DEFAULT 'e1') RETURNS uuid LANGUAGE sql AS $$
  INSERT INTO public.quo_messages (quo_message_id, conversation_id, sender, direction, status, text, message_time)
  VALUES (gen_random_uuid()::text, (side || '000000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid, who, CASE who WHEN 'agent' THEN 'outbound' ELSE 'inbound' END, 'received', body, clock_timestamp() - ago)
  RETURNING id $$;
CREATE FUNCTION pg_temp.claim(n int) RETURNS jsonb LANGUAGE sql AS $$
  SELECT r FROM jsonb_array_elements(public.claim_technician_delay_checks(10)) r WHERE r->>'lead_id' = pg_temp.lead(n)::text $$;
-- The customer writes, AI answers.
CREATE FUNCTION pg_temp.complain(n int, decision text DEFAULT 'late', body text DEFAULT 'Still waiting, nobody is here') RETURNS text LANGUAGE plpgsql AS $$
DECLARE m uuid := pg_temp.say(n, body); c jsonb := pg_temp.claim(n);
BEGIN RETURN public.finish_technician_delay_check(pg_temp.lead(n), (c->>'claim')::uuid, (c->>'message_at')::timestamptz, decision, m); END $$;
CREATE FUNCTION pg_temp.a(n int) RETURNS public.technician_delay_alerts LANGUAGE sql AS $$
  SELECT x FROM public.technician_delay_alerts x WHERE lead_id = pg_temp.lead(n) ORDER BY (closed_at IS NULL) DESC, created_at DESC LIMIT 1 $$;
CREATE FUNCTION pg_temp.send(n int) RETURNS jsonb LANGUAGE sql AS $$
  SELECT r FROM jsonb_array_elements(public.claim_technician_delay_sends(10)) r WHERE r->>'alert_id' = (pg_temp.a(n)).id::text $$;
CREATE FUNCTION pg_temp.texts(n int) RETURNS bigint LANGUAGE sql AS $$
  SELECT count(*) FROM public.technician_delay_alerts WHERE lead_id = pg_temp.lead(n) AND status NOT IN ('office', 'trial') $$;
CREATE FUNCTION pg_temp.age(n int, by_ interval) RETURNS void LANGUAGE sql AS $$
  UPDATE public.technician_delay_alerts SET created_at = created_at - by_, sent_at = sent_at - by_ WHERE lead_id = pg_temp.lead(n) $$;
CREATE FUNCTION pg_temp.notified(n int) RETURNS bigint LANGUAGE sql AS $$
  SELECT count(*) FROM public.notifications WHERE lead_id = pg_temp.lead(n) AND kind = 'technician_delay_alert' $$;
CREATE FUNCTION pg_temp.deliver(n int, state text, mid text, body text) RETURNS void LANGUAGE sql AS $$
  INSERT INTO public.quo_messages (quo_message_id, conversation_id, sender, direction, status, text, message_time)
  VALUES (mid, ('e2000000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid, 'agent', 'outbound', state, body, clock_timestamp())
  ON CONFLICT (quo_message_id) DO UPDATE SET status = excluded.status $$;

INSERT INTO public.quo_phone_numbers VALUES ('f0000000-0000-4000-8000-000000000001', 'PNline1', '+15550400001', true);
SELECT pg_temp.job(n) FROM generate_series(1, 21) n;
SELECT pg_temp.ok('1 it starts in Trial', (SELECT mode FROM marshmallow_private.delay_alert_config) = 'trial');

-- Trial.
SELECT pg_temp.ok('2 Trial records the exact text, sends nothing and notifies nobody', pg_temp.complain(1) = 'trial_send'
  AND (pg_temp.a(1)).status = 'trial' AND (pg_temp.a(1)).body LIKE 'Hi Sam Tech,%' AND (pg_temp.a(1)).closed_at IS NOT NULL
  AND public.claim_technician_delay_sends(10) = '[]' AND pg_temp.notified(1) = 0);
SELECT pg_temp.ok('3 Trial counts a repeated complaint once too', pg_temp.complain(1) = 'repeat' AND (pg_temp.a(1)).complaint_count = 2);
SELECT pg_temp.mode('on');
SELECT pg_temp.ok('4 switching On starts clean: a trial row does not block the first real text', pg_temp.complain(1) = 'send');

-- The normal path.
DO $$ DECLARE before bigint := pg_temp.calls(); BEGIN
  PERFORM pg_temp.say(2, 'Is he coming?');
  PERFORM pg_temp.ok('5 a customer text calls the function at once', pg_temp.calls() = before + 1); END $$;
CREATE TEMP TABLE c AS SELECT pg_temp.claim(2) v;
SELECT pg_temp.ok('6 AI gets the chat, appointment and local time, but no phone, address or name',
  (SELECT v->>'appointment' <> '' AND v->>'now_local' <> '' AND v::text NOT LIKE '%5550%' AND v::text NOT LIKE '%Street%' AND v::text NOT LIKE '%Mark%' FROM c));
SELECT pg_temp.ok('7 a claimed text is not handed out twice', pg_temp.claim(2) IS NULL);
SELECT pg_temp.ok('8 "none" changes nothing', public.finish_technician_delay_check(pg_temp.lead(2), (SELECT (v->>'claim')::uuid FROM c), (SELECT (v->>'message_at')::timestamptz FROM c), 'none') = 'no_delay' AND pg_temp.a(2) IS NULL);
SELECT pg_temp.ok('9 an old claim cannot answer again', public.finish_technician_delay_check(pg_temp.lead(2), (SELECT (v->>'claim')::uuid FROM c), now(), 'late') = 'stale');
SELECT pg_temp.ok('10 a delay turns the alert on', pg_temp.complain(2) = 'send' AND (pg_temp.a(2)).status = 'queued' AND (pg_temp.a(2)).closed_at IS NULL);
CREATE TEMP TABLE s AS SELECT pg_temp.send(2) v;
SELECT pg_temp.ok('11 the requested message, to the assigned technician only, from the line already used',
  (SELECT v->>'to' = '+15550300002' AND v->>'from' = 'PNline1' AND v->>'body' =
    E'Hi Sam Tech,\n\nThe customer is still waiting for you. Kindly call or text the customer and provide an update on your estimated arrival time (ETA).\n\nCustomer #1\nCustomer Name: Mark 2\nCustomer Number: (555) 020-0002\nCustomer Address: 123 Street, City, NY 10001' FROM s));
SELECT pg_temp.ok('12 a text is handed out once', pg_temp.send(2) IS NULL);
SELECT public.record_technician_delay_send((pg_temp.a(2)).id, 'accepted', 'AC2');
SELECT pg_temp.ok('13 Quo accepted: sent, with the seconds in Activity Logs', (pg_temp.a(2)).status = 'sent'
  AND (pg_temp.a(2)).sent_at IS NOT NULL AND EXISTS (SELECT 1 FROM public.activity_logs WHERE action = 'technician_delay_alert_sent' AND target_id = pg_temp.lead(2)::text AND details LIKE '%seconds after%'));
SELECT pg_temp.deliver(2, 'delivered', 'AC2', 'x');
SELECT pg_temp.ok('14 the delivery report marks it delivered', (pg_temp.a(2)).status = 'delivered' AND (pg_temp.a(2)).delivered_at IS NOT NULL);
SELECT pg_temp.ok('15 success needs nobody: no office notification', pg_temp.notified(2) = 0);

-- Duplicates.
SELECT pg_temp.ok('16 the same complaint again is counted, not texted', pg_temp.complain(2) = 'repeat' AND (pg_temp.a(2)).complaint_count = 2 AND pg_temp.texts(2) = 1);
SELECT pg_temp.fails('17 a second open alert for one job is impossible', format('INSERT INTO public.technician_delay_alerts (lead_id, reason, status) VALUES (%L, ''late'', ''queued'')', pg_temp.lead(2)), '23505');
SELECT pg_temp.age(2, '59 minutes');
SELECT pg_temp.ok('18 59 minutes later is still a repeat', pg_temp.complain(2) = 'repeat');
SELECT pg_temp.age(2, '2 minutes');
SELECT pg_temp.ok('19 after 60 minutes with no technician reply, one new text', pg_temp.complain(2) = 'send' AND pg_temp.texts(2) = 2
  AND (SELECT count(*) FROM public.technician_delay_alerts WHERE lead_id = pg_temp.lead(2) AND closed_at IS NULL) = 1);
SELECT public.record_technician_delay_send((pg_temp.send(2)->>'alert_id')::uuid, 'accepted', 'AC2b');
SELECT pg_temp.age(2, '61 minutes');
SELECT pg_temp.say(2, 'On my way', '5 minutes', 'customer', 'e2');
SELECT pg_temp.ok('20 the technician replied: the office is told instead of another text', pg_temp.complain(2) = 'office' AND pg_temp.texts(2) = 2 AND pg_temp.notified(2) = 2);
SELECT pg_temp.ok('21 the office is not told twice within the hour', pg_temp.complain(2) = 'repeat' AND pg_temp.notified(2) = 2);
DO $$ BEGIN FOR i IN 1..3 LOOP PERFORM pg_temp.complain(3); PERFORM public.record_technician_delay_send((pg_temp.send(3)->>'alert_id')::uuid, 'accepted', 'AC3' || i); PERFORM pg_temp.age(3, '61 minutes'); END LOOP; END $$;
SELECT pg_temp.ok('22 at most 3 texts per job in 24 hours, then the office', pg_temp.complain(3) = 'office' AND pg_temp.texts(3) = 3);

-- Timing and unclear jobs.
UPDATE public.leads SET scheduled_time_start = '23:59:59' WHERE id IN (pg_temp.lead(4), pg_temp.lead(5));
SELECT pg_temp.ok('23 before the appointment time only the office is told', pg_temp.complain(4) = 'office' AND (pg_temp.a(4)).note LIKE '%before the appointment%' AND pg_temp.texts(4) = 0);
SELECT pg_temp.ok('24 "nobody contacted me" on the day does text the technician', pg_temp.complain(5, 'no_contact', 'Nobody called me') = 'send');
UPDATE public.leads SET scheduled_time_start = '00:00' WHERE id = pg_temp.lead(4);
SELECT pg_temp.ok('25 the same customer after the start time: now the technician is texted', pg_temp.complain(4) = 'send');
UPDATE public.leads SET customer_phone = '(555) 020-0006' WHERE id = pg_temp.lead(7);
SELECT pg_temp.say(6, 'where is he');
SELECT pg_temp.ok('26 a customer with two jobs today is marked unclear, once', (SELECT bool_and(ambiguous) AND count(*) = 1 FROM marshmallow_private.delay_alert_queue WHERE lead_id IN (pg_temp.lead(6), pg_temp.lead(7))));
DO $$ DECLARE q record; m uuid; r text; c jsonb; BEGIN
  SELECT lead_id INTO q FROM marshmallow_private.delay_alert_queue WHERE lead_id IN (pg_temp.lead(6), pg_temp.lead(7));
  SELECT id INTO m FROM public.quo_messages WHERE text = 'where is he';
  SELECT x INTO c FROM jsonb_array_elements(public.claim_technician_delay_checks(10)) x WHERE x->>'lead_id' = q.lead_id::text;
  r := public.finish_technician_delay_check(q.lead_id, (c->>'claim')::uuid, (c->>'message_at')::timestamptz, 'late', m);
  PERFORM pg_temp.ok('27 two jobs: the office decides', r = 'office' AND pg_temp.texts(6) + pg_temp.texts(7) = 0); END $$;
UPDATE public.leads SET scheduled_date = scheduled_date + 2 WHERE id = pg_temp.lead(8);
UPDATE public.leads SET status = 'paid' WHERE id = pg_temp.lead(9);
UPDATE public.leads SET tech_number = NULL WHERE id = pg_temp.lead(10);
SELECT pg_temp.say(n, 'hello?') FROM generate_series(8, 10) n;
SELECT pg_temp.ok('28 another day, a closed job or no technician: AI is not even asked', NOT EXISTS (SELECT 1 FROM marshmallow_private.delay_alert_queue WHERE lead_id IN (pg_temp.lead(8), pg_temp.lead(9), pg_temp.lead(10))));
-- A returning customer: the chat is still linked to their old, paid job.
UPDATE public.leads SET customer_phone = '(555) 020-0011' WHERE id = pg_temp.lead(9);
UPDATE public.quo_conversations SET linked_lead_id = pg_temp.lead(9) WHERE quo_conversation_id = 'CX11';
SELECT pg_temp.ok('29 a chat still linked to an old job alerts today''s job', pg_temp.complain(11) = 'send' AND (pg_temp.a(11)).tech_key = '5550300011');
SELECT pg_temp.ok('30 local time follows the address when the state field is empty',
  marshmallow_private.delay_alert_timezone(jsonb_populate_record(NULL::public.leads, '{"address":"9 Main St, Los Angeles, CA 90001"}')) = 'America/Los_Angeles'
  AND marshmallow_private.delay_alert_timezone(jsonb_populate_record(NULL::public.leads, '{"state":"TX"}')) = 'America/Chicago'
  AND marshmallow_private.delay_alert_timezone(jsonb_populate_record(NULL::public.leads, '{"address":"unknown"}')) IS NULL);
SELECT pg_temp.ok('31 missing details leave their line out', marshmallow_private.delay_alert_body(jsonb_populate_record(NULL::public.leads, '{"customer_name":"Mark","address":"1 A St","city":"Dallas","state":"TX","zip_code":"75001"}'))
  LIKE E'Hi there,%(ETA).\n\nCustomer Name: Mark\nCustomer Address: 1 A St, Dallas, TX 75001');

-- Evidence.
DO $$ DECLARE m uuid; c jsonb; BEGIN
  m := pg_temp.say(12, 'We are on the way', '1 minute', 'agent'); PERFORM pg_temp.say(12, 'ok'); c := pg_temp.claim(12);
  PERFORM pg_temp.ok('32 our own words are never a complaint', public.finish_technician_delay_check(pg_temp.lead(12), (c->>'claim')::uuid, (c->>'message_at')::timestamptz, 'late', m) = 'no_evidence' AND pg_temp.a(12) IS NULL);
  m := pg_temp.say(12, 'nobody came', '2 hours'); PERFORM pg_temp.say(12, 'thanks'); c := pg_temp.claim(12);
  PERFORM pg_temp.ok('33 an old complaint does not count for a new text', public.finish_technician_delay_check(pg_temp.lead(12), (c->>'claim')::uuid, (c->>'message_at')::timestamptz, 'no_show', m) = 'no_evidence'); END $$;
DO $$ DECLARE m uuid := pg_temp.say(13, 'still waiting'); c jsonb := pg_temp.claim(13); BEGIN
  PERFORM pg_temp.say(13, 'hello??');
  PERFORM public.finish_technician_delay_check(pg_temp.lead(13), (c->>'claim')::uuid, (c->>'message_at')::timestamptz, 'late', m);
  PERFORM pg_temp.ok('34 a text that arrives during a check is read next', pg_temp.claim(13) IS NOT NULL); END $$;

-- Last-moment changes and failures.
SELECT pg_temp.complain(14);
UPDATE public.leads SET tech_number = '555-999-0000' WHERE id = pg_temp.lead(14);
SELECT pg_temp.ok('35 the technician changed before sending: nobody is texted, the alert closes', pg_temp.send(14) IS NULL AND (pg_temp.a(14)).closed_reason = 'job_changed' AND (pg_temp.a(14)).status = 'failed');
SELECT pg_temp.complain(15); SELECT pg_temp.mode('off');
SELECT pg_temp.ok('36 Off stops a queued text', pg_temp.send(15) IS NULL );
SELECT pg_temp.say(16, 'hello');
SELECT pg_temp.ok('36b Off: a new text is not queued', NOT EXISTS (SELECT 1 FROM marshmallow_private.delay_alert_queue WHERE lead_id = pg_temp.lead(16)));
SELECT pg_temp.mode('on');
SELECT pg_temp.complain(16); SELECT pg_temp.send(16);
SELECT pg_temp.ok('37 a clear "try later" from Quo is queued again', public.record_technician_delay_send((pg_temp.a(16)).id, 'retry', NULL, 'busy') = 'queued');
UPDATE public.technician_delay_alerts SET next_attempt_at = now() WHERE lead_id = pg_temp.lead(16);
SELECT pg_temp.send(16);
SELECT pg_temp.ok('38 no answer from Quo: unknown, the office is told, never sent again by itself',
  public.record_technician_delay_send((pg_temp.a(16)).id, 'unknown', NULL, 'no answer') = 'unknown' AND pg_temp.notified(16) = 2 AND pg_temp.send(16) IS NULL);
SELECT pg_temp.deliver(16, 'delivered', 'AC16', (pg_temp.a(16)).body);
SELECT pg_temp.ok('39 the delivery report then proves it went out and clears the notice', (pg_temp.a(16)).status = 'delivered' AND (pg_temp.a(16)).quo_message_id = 'AC16'
  AND NOT EXISTS (SELECT 1 FROM public.notifications WHERE lead_id = pg_temp.lead(16) AND NOT read));
SELECT pg_temp.complain(17); SELECT public.record_technician_delay_send((pg_temp.send(17)->>'alert_id')::uuid, 'accepted', 'AC17');
SELECT pg_temp.deliver(17, 'undelivered', 'AC17', 'x');
SELECT pg_temp.ok('40 the carrier did not deliver: failed, Admin and Processor are told', (pg_temp.a(17)).status = 'failed' AND pg_temp.notified(17) = 2
  AND (SELECT count(DISTINCT user_id) FROM public.notifications WHERE lead_id = pg_temp.lead(17)) = 2);
UPDATE public.leads SET status = 'job_in_progress' WHERE id = pg_temp.lead(17);
SELECT pg_temp.ok('41 the job moved on: the alert closes and its notices clear', (pg_temp.a(17)).closed_reason = 'job_changed' AND NOT EXISTS (SELECT 1 FROM public.notifications WHERE lead_id = pg_temp.lead(17) AND NOT read));

-- The safety sweep.
SELECT pg_temp.complain(18); SELECT pg_temp.send(18);
UPDATE public.technician_delay_alerts SET sending_at = now() - interval '1 minute' WHERE lead_id = pg_temp.lead(18);
SELECT pg_temp.say(19, 'anyone?', '70 seconds');
DO $$ DECLARE before bigint := pg_temp.calls(); BEGIN
  PERFORM marshmallow_private.delay_alert_sweep(); PERFORM marshmallow_private.delay_alert_sweep();
  PERFORM pg_temp.ok('42 a send that stopped half way becomes unknown', (pg_temp.a(18)).status = 'unknown');
  PERFORM pg_temp.ok('43 no answer in 60 seconds: the office is told once and the check is called again', pg_temp.notified(19) = 2 AND pg_temp.calls() > before); END $$;
DELETE FROM public.technician_delay_alerts WHERE status = 'queued';
UPDATE marshmallow_private.delay_alert_queue SET read_through = message_at;
DO $$ DECLARE before bigint := pg_temp.calls(); BEGIN
  PERFORM marshmallow_private.delay_alert_sweep();
  PERFORM pg_temp.ok('44 nothing waiting: the function is not called', pg_temp.calls() = before); END $$;
SELECT pg_temp.ok('45 the timer runs every 20 seconds', (SELECT schedule FROM cron.job WHERE jobname = 'technician-delay-alert') = '20 seconds');
DO $$ DECLARE c jsonb; BEGIN
  PERFORM pg_temp.say(20, 'hello'); c := pg_temp.claim(20);
  PERFORM pg_temp.ok('46 a failed AI call frees the text for another try, 3 at most', public.finish_technician_delay_check(pg_temp.lead(20), (c->>'claim')::uuid, now(), NULL) = 'retry'
    AND (SELECT c2 IS NOT NULL AND public.finish_technician_delay_check(pg_temp.lead(20), (c2->>'claim')::uuid, now(), NULL) = 'retry' FROM (SELECT pg_temp.claim(20) c2) x)
    AND pg_temp.claim(20) IS NOT NULL);
  UPDATE marshmallow_private.delay_alert_queue SET claimed_at = NULL WHERE lead_id = pg_temp.lead(20);
  PERFORM pg_temp.ok('47 not a 4th time', pg_temp.claim(20) IS NULL); END $$;

-- People.
SET LOCAL ROLE authenticated;
CREATE TEMP TABLE seen(n int, rows bigint, flags jsonb);
DO $$ BEGIN FOR i IN 1..6 LOOP PERFORM pg_temp.u(i);
  INSERT INTO seen SELECT i, (SELECT count(*) FROM public.technician_delay_alerts), public.get_technician_delay_alerts(ARRAY[pg_temp.lead(16), pg_temp.lead(8)]); END LOOP; END $$;
SELECT pg_temp.ok('48 Admin and Processor read alerts; CS, CS Admin and Operators cannot read the table', (SELECT bool_and((rows > 0) = (n IN (1, 2))) FROM seen));
SELECT pg_temp.ok('49 CS Admin gets on/off only, without technician details', (SELECT jsonb_array_length(flags) = 1 AND flags::text NOT LIKE '%tech%' AND flags::text NOT LIKE '%quote%' AND flags::text NOT LIKE '%status%' FROM seen WHERE n = 4));
SELECT pg_temp.ok('50 CS and Operators get nothing', (SELECT bool_and(flags = '[]') FROM seen WHERE n IN (3, 5, 6)));
SELECT pg_temp.u(2);
SELECT pg_temp.ok('51 a Processor can press the button', public.send_technician_delay_alert(pg_temp.lead(21))->>'status' = 'queued');
SELECT pg_temp.fails('52 not twice within the hour', format('SELECT public.send_technician_delay_alert(%L)', pg_temp.lead(21)), '22023');
SELECT pg_temp.fails('53 not for a paid job', format('SELECT public.send_technician_delay_alert(%L)', pg_temp.lead(9)), '22023');
DO $$ DECLARE i int; BEGIN FOREACH i IN ARRAY ARRAY[3, 4, 5, 6, 0] LOOP PERFORM pg_temp.u(i);
  PERFORM pg_temp.fails('54 user ' || i || ' cannot send', format('SELECT public.send_technician_delay_alert(%L)', pg_temp.lead(20)), '42501'); END LOOP; END $$;
SELECT pg_temp.u(4);
SELECT pg_temp.fails('55 CS Admin cannot resolve', format('SELECT public.resolve_technician_delay_alert(%L)', (SELECT flags->0->>'id' FROM seen WHERE n = 4)), '42501');
SELECT pg_temp.u(2);
SELECT pg_temp.ok('56 a Processor can resolve, once', public.resolve_technician_delay_alert((SELECT (flags->0->>'id')::uuid FROM seen WHERE n = 2)) AND NOT public.resolve_technician_delay_alert((SELECT (flags->0->>'id')::uuid FROM seen WHERE n = 2)));
SELECT pg_temp.fails('57 a Processor cannot change the mode', 'SELECT public.technician_delay_alert_settings(''off'')', '42501');
SELECT pg_temp.fails('58 nobody signed in can write alerts directly', format('INSERT INTO public.technician_delay_alerts (lead_id, reason, status) VALUES (%L, ''late'', ''queued'')', pg_temp.lead(20)), '42501');
SELECT pg_temp.fails('59 nobody signed in can use the worker functions', 'SELECT public.claim_technician_delay_sends(1)', '42501');
SELECT pg_temp.u(1);
SELECT pg_temp.ok('60 an Admin changes the mode and sees the AI checks', (SELECT r->>'mode' = 'off' AND jsonb_array_length(r->'checks') BETWEEN 20 AND 30 AND r->'checks'->0 ? 'quote' FROM (SELECT public.technician_delay_alert_settings('off') r) x));
SELECT pg_temp.fails('61 the button does not work when switched off', format('SELECT public.send_technician_delay_alert(%L)', pg_temp.lead(20)), '22023');
RESET ROLE;
SELECT pg_temp.ok('62 the mode change is in Activity Logs', EXISTS (SELECT 1 FROM public.activity_logs WHERE action = 'technician_delay_alert_mode' AND details LIKE '%Off%'));
SELECT pg_temp.ok('63 alerts never changed a job''s status or appointment time', (SELECT status FROM public.leads WHERE id = pg_temp.lead(2)) = 'scheduled' AND (SELECT scheduled_time_start FROM public.leads WHERE id = pg_temp.lead(2)) = '00:00');
SELECT name, result FROM checks ORDER BY n;
ROLLBACK;
