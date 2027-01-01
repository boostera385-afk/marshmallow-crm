-- WRITE-BASED, disposable fixture only; never run on shared production.
-- Behavioral checks for 20261231004200_customer_mood.sql and 20261231004300_customer_mood_timer.sql.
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
CREATE FUNCTION pg_temp.lead(n int) RETURNS uuid LANGUAGE sql AS $$ SELECT ('d0000000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid $$;
CREATE FUNCTION pg_temp.chat(n int) RETURNS uuid LANGUAGE sql AS $$ SELECT ('e0000000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid $$;
CREATE FUNCTION pg_temp.say(chat int, who text, body text, ago interval, kind text DEFAULT 'received') RETURNS void LANGUAGE sql AS $$
  INSERT INTO public.quo_messages (quo_message_id, conversation_id, sender, direction, status, text, message_time)
  VALUES (gen_random_uuid()::text, pg_temp.chat(chat), who, CASE who WHEN 'agent' THEN 'outbound' ELSE 'inbound' END, kind, body, now() - ago) $$;
CREATE TEMP TABLE batch(v jsonb); GRANT ALL ON batch TO service_role;
CREATE FUNCTION pg_temp.claim(lim int DEFAULT 20) RETURNS jsonb LANGUAGE plpgsql AS $$
BEGIN DELETE FROM batch; INSERT INTO batch SELECT public.claim_customer_mood_checks(lim); RETURN (SELECT v FROM batch); END $$;
CREATE FUNCTION pg_temp.item(n int) RETURNS jsonb LANGUAGE sql AS $$
  SELECT r FROM batch, jsonb_array_elements(v) r WHERE r->>'lead_id' = pg_temp.lead(n)::text $$;
CREATE FUNCTION pg_temp.save(n int, mood text, quote text) RETURNS boolean LANGUAGE sql AS $$
  SELECT public.save_customer_mood(pg_temp.lead(n), (pg_temp.item(n)->>'claim')::timestamptz, (pg_temp.item(n)->>'read_through')::timestamptz, mood, quote) $$;
CREATE FUNCTION pg_temp.mood(n int) RETURNS text LANGUAGE sql SECURITY DEFINER AS $$
  SELECT coalesce(mood, '-') || '/' || source || '/' || coalesce(quote, '-') FROM public.lead_customer_moods WHERE lead_id = pg_temp.lead(n) $$;

INSERT INTO public.leads (id, status, created_by, customer_phone, created_at, job_id)
SELECT pg_temp.lead(n), s, CASE WHEN n = 1 THEN '20000000-0000-4000-8000-000000000003'::uuid END, '(555) 010-000' || n, now() - interval '2 days', 'MOOD-' || n
FROM (VALUES (1, 'urgent_job'), (2, 'scheduled'), (3, 'paid'), (4, 'need_tech'), (5, 'need_tech'), (6, 'need_tech')) v(n, s);
INSERT INTO public.quo_conversations VALUES
  (pg_temp.chat(1), 'M1', pg_temp.lead(1), '+15550100001'), (pg_temp.chat(2), 'M2', NULL, '+15550100002'),
  (pg_temp.chat(3), 'M3', pg_temp.lead(3), '+15550100003'), (pg_temp.chat(4), 'M4', pg_temp.lead(4), '+15550100004'),
  (pg_temp.chat(5), 'M5', pg_temp.lead(5), '+15550100005');
SELECT pg_temp.say(1, 'agent', 'We will be there at 3', '3 hours'), pg_temp.say(1, 'customer', 'Nobody came. Third time!', '2 hours'),
  pg_temp.say(1, 'customer', 'call transcript text', '90 minutes', 'call.transcript.completed'),
  pg_temp.say(2, 'customer', 'How long will it take?', '1 hour'), pg_temp.say(3, 'customer', 'Thanks, paid', '1 hour'),
  pg_temp.say(4, 'agent', 'Hello, are you there?', '1 hour'), pg_temp.say(5, 'customer', 'I need it now', '10 seconds');

SET LOCAL ROLE service_role;
SELECT pg_temp.claim();
SELECT pg_temp.ok('1 claims open leads with a new customer text, linked or matched by phone, newest first; not closed, team-only or still-typing chats',
  (SELECT array_agg(r->>'lead_id' ORDER BY o) FROM batch, jsonb_array_elements(v) WITH ORDINALITY x(r, o)) = ARRAY[pg_temp.lead(2)::text, pg_temp.lead(1)::text]);
SELECT pg_temp.ok('2 gives the texts oldest first with who wrote them, without calls',
  (SELECT jsonb_agg(jsonb_build_array(m->>'side', m->>'text')) FROM jsonb_array_elements(pg_temp.item(1)->'messages') m)
    = '[["team","We will be there at 3"],["customer","Nobody came. Third time!"]]');
SELECT pg_temp.ok('3 a claimed lead is not handed out twice', (SELECT count(*) FROM jsonb_array_elements(public.claim_customer_mood_checks(20))) = 0);
SELECT pg_temp.ok('4 a result is saved with the customer''s words', pg_temp.save(1, 'angry', 'Third time!') AND pg_temp.mood(1) = 'angry/ai/Third time!');
SELECT pg_temp.ok('5 an unclear result shows no mood and keeps no quote', pg_temp.save(2, NULL, 'x') AND pg_temp.mood(2) = '-/ai/-');
SELECT pg_temp.ok('6 an old claim cannot save again', NOT pg_temp.save(1, 'calm', 'x') AND pg_temp.mood(1) = 'angry/ai/Third time!');
SELECT pg_temp.ok('7 nothing new: nothing to claim', pg_temp.claim() = '[]');
RESET ROLE;
SELECT pg_temp.fails('8 an unknown mood is refused', format($q$INSERT INTO public.lead_customer_moods (lead_id, mood) VALUES (%L, 'sad')$q$, pg_temp.lead(5)), '23514');

-- Who sees it.
SET LOCAL ROLE authenticated;
CREATE TEMP TABLE seen(n int, c bigint);
SELECT pg_temp.u(1); INSERT INTO seen SELECT 1, count(*) FROM public.lead_customer_moods;
SELECT pg_temp.u(2); INSERT INTO seen SELECT 2, count(*) FROM public.lead_customer_moods;
SELECT pg_temp.u(3); INSERT INTO seen SELECT 3, count(*) FROM public.lead_customer_moods;
SELECT pg_temp.u(4); INSERT INTO seen SELECT 4, count(*) FROM public.lead_customer_moods;
SELECT pg_temp.u(5); INSERT INTO seen SELECT 5, count(*) FROM public.lead_customer_moods;
SELECT pg_temp.ok('9 by default Admin and CS Admin see moods; Processor, CS and Operators do not',
  (SELECT array_agg(c ORDER BY n) FROM seen) = ARRAY[2, 0, 0, 2, 0]::bigint[]);
RESET ROLE;
INSERT INTO public.navigation_permissions
SELECT ('20000000-0000-4000-8000-00000000000' || n)::uuid, 'customer_mood', true FROM unnest(ARRAY[2, 3, 5, 6]) n;
SET LOCAL ROLE authenticated;
SELECT pg_temp.u(3);
SELECT pg_temp.ok('10 a granted CS user sees moods only on leads they can read', (SELECT array_agg(lead_id) FROM public.lead_customer_moods) = ARRAY[pg_temp.lead(1)]);
SELECT pg_temp.u(5);
SELECT pg_temp.ok('11 a grant never opens moods to an Operator', (SELECT count(*) FROM public.lead_customer_moods) = 0);
SELECT pg_temp.u(0);
SELECT pg_temp.ok('12 signed out sees nothing', (SELECT count(*) FROM public.lead_customer_moods) = 0);

-- By hand.
SELECT pg_temp.u(3);
SELECT pg_temp.fails('13 a granted CS user cannot set a mood', format('SELECT public.set_customer_mood(%L, ''calm'')', pg_temp.lead(1)), '42501');
SELECT pg_temp.u(2);
SELECT pg_temp.fails('14 nor can a granted Processor', format('SELECT public.set_customer_mood(%L, ''calm'')', pg_temp.lead(1)), '42501');
SELECT pg_temp.fails('15 nobody writes the table directly', format('UPDATE public.lead_customer_moods SET mood = ''calm'' WHERE lead_id = %L', pg_temp.lead(1)), '42501');
SELECT pg_temp.fails('16 nobody signed in can claim or save AI checks', 'SELECT public.claim_customer_mood_checks(1)', '42501');
SELECT pg_temp.u(4);
SELECT pg_temp.fails('17 CS Admin cannot set a mood on a lead hidden from them', format('SELECT public.set_customer_mood(%L, ''calm'')', pg_temp.lead(3)), '42501');
SELECT pg_temp.fails('18 an unknown mood is refused by hand too', format('SELECT public.set_customer_mood(%L, ''sad'')', pg_temp.lead(1)), '22023');
SELECT pg_temp.ok('19 CS Admin sets a mood by hand', public.set_customer_mood(pg_temp.lead(1), 'hurry') @> '{"mood":"hurry","source":"manual","quote":null}');
RESET ROLE;
SELECT pg_temp.ok('20 the change is audited with the person and both moods',
  (SELECT user_name = 'User 4' AND details::jsonb @> '{"mood_from":"angry","mood_to":"hurry","message":"Customer mood set to In a hurry by hand."}'
     FROM public.activity_logs WHERE action = 'customer_mood_set' AND target_id = pg_temp.lead(1)::text));

SELECT pg_temp.say(1, 'customer', 'Hello??', '5 minutes'), pg_temp.say(2, 'customer', 'Sounds good', '5 minutes');
SET LOCAL ROLE service_role;
SELECT pg_temp.claim();
SELECT pg_temp.ok('21 a manual mood is not read by AI; a new text on another lead is', jsonb_array_length((SELECT v FROM batch)) = 1 AND pg_temp.item(2) IS NOT NULL);
RESET ROLE;
SET LOCAL ROLE authenticated; SELECT pg_temp.u(1); SELECT public.set_customer_mood(pg_temp.lead(2), 'casual'); RESET ROLE;
SET LOCAL ROLE service_role;
SELECT pg_temp.ok('22 a mood set by hand during an AI check wins', NOT pg_temp.save(2, 'calm', 'Sounds good') AND pg_temp.mood(2) = 'casual/manual/-');
RESET ROLE;
SET LOCAL ROLE authenticated; SELECT pg_temp.u(4);
SELECT pg_temp.ok('23 "Use AI again" clears the manual mood', public.set_customer_mood(pg_temp.lead(1), NULL) @> '{"mood":null,"source":"ai"}');
RESET ROLE;
SET LOCAL ROLE service_role;
SELECT pg_temp.claim();
SELECT pg_temp.ok('24 and the chat is read again', pg_temp.item(1)->'messages' @> '[{"text":"Hello??"}]');
RESET ROLE;

-- Failure, newer text during a check, chat moved, switch, timer.
UPDATE marshmallow_private.customer_mood_queue SET claimed_at = now() - interval '16 minutes' WHERE lead_id = pg_temp.lead(1);
SET LOCAL ROLE service_role;
SELECT pg_temp.claim();
SELECT pg_temp.ok('25 a check that never finished is retried after 15 minutes', pg_temp.item(1) IS NOT NULL);
RESET ROLE;
SELECT pg_temp.say(1, 'customer', 'Never mind, he is here!', '2 minutes');
SET LOCAL ROLE service_role;
SELECT pg_temp.save(1, 'hurry', 'Hello??');
SELECT pg_temp.claim();
SELECT pg_temp.ok('26 a text that arrives during a check is read next', pg_temp.item(1)->'messages' @> '[{"text":"Never mind, he is here!"}]' AND pg_temp.save(1, 'calm', 'he is here!'));
RESET ROLE;
UPDATE public.quo_conversations SET linked_lead_id = pg_temp.lead(6) WHERE id = pg_temp.chat(1);
SET LOCAL ROLE service_role;
SELECT pg_temp.claim();
SELECT pg_temp.ok('27 a chat moved to another lead takes its mood away from the first', pg_temp.mood(1) = '-/ai/-' AND pg_temp.item(6) IS NOT NULL);
RESET ROLE;
SET LOCAL ROLE authenticated; SELECT pg_temp.u(4);
SELECT pg_temp.fails('28 only Admin uses the on / off switch', 'SELECT public.customer_mood_switch(false)', '42501');
SELECT pg_temp.u(1);
SELECT pg_temp.ok('29 Admin reads it and turns it off', public.customer_mood_switch() AND NOT public.customer_mood_switch(false));
RESET ROLE;
UPDATE marshmallow_private.customer_mood_queue SET read_through = NULL, claimed_at = NULL;
SELECT marshmallow_private.cron_customer_mood();
SET LOCAL ROLE service_role;
SELECT pg_temp.ok('30 off: nothing is claimed and the timer calls nothing; shown moods stay', pg_temp.claim() = '[]' AND pg_temp.mood(2) = 'casual/manual/-');
RESET ROLE;
SELECT pg_temp.ok('31 off: no HTTP call', (SELECT count(*) FROM net.calls) = 0);
SET LOCAL ROLE authenticated; SELECT public.customer_mood_switch(true); RESET ROLE;
SELECT marshmallow_private.cron_customer_mood();
SELECT pg_temp.ok('32 on with work waiting: one call with the cron secret, every 5 minutes',
  (SELECT count(*) = 1 AND bool_and(url = 'https://synthetic.invalid/functions/v1/customer-mood' AND headers->>'x-cron-secret' = 'synthetic-secret') FROM net.calls)
  AND (SELECT schedule = '*/5 * * * *' FROM cron.job WHERE jobname = 'customer-mood'));
SELECT pg_temp.ok('33 no lead status, and nothing else on a lead, was changed by moods',
  (SELECT string_agg(status, ',' ORDER BY id) FROM public.leads WHERE job_id LIKE 'MOOD-%') = 'urgent_job,scheduled,paid,need_tech,need_tech,need_tech');
SELECT pg_temp.ok('34 moods are published for live updates', EXISTS (SELECT 1 FROM pg_publication_tables WHERE tablename = 'lead_customer_moods'));
SELECT name, result FROM checks ORDER BY n;
ROLLBACK;
