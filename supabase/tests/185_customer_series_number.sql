-- Disposable fixture only (scripts/test-customer-series-db.mjs). NEVER run on the shared project.
CREATE FUNCTION public.t_lead(n int) RETURNS uuid LANGUAGE sql IMMUTABLE AS $$ SELECT ('18000000-0000-4000-9000-'||lpad(n::text,12,'0'))::uuid $$;
CREATE FUNCTION public.t_as(n int) RETURNS void LANGUAGE sql AS $$ SELECT set_config('request.jwt.claim.sub','18000000-0000-4000-8000-'||lpad(n::text,12,'0'),false) $$;
CREATE FUNCTION public.t_err(q text) RETURNS text LANGUAGE plpgsql AS $$ BEGIN EXECUTE q; RETURN 'ok'; EXCEPTION WHEN OTHERS THEN RETURN sqlstate; END $$;
CREATE TEMP TABLE results(id serial, name text, ok boolean);
GRANT ALL ON results TO authenticated; GRANT USAGE ON SEQUENCE results_id_seq TO authenticated;
GRANT EXECUTE ON FUNCTION public.t_lead(int),public.t_as(int),public.t_err(text) TO authenticated;

SET ROLE authenticated;
SELECT public.t_as(2);
INSERT INTO results(name,ok) SELECT 'next number follows the series, not an old typo, a resend or an inbound text',
  r->>'number'='5' AND r->>'source'='next' FROM (SELECT public.suggest_tech_series(public.t_lead(1)) r) x;
INSERT INTO results(name,ok) SELECT 'a job already sent in the chat keeps its number',
  r->>'number'='4' AND r->>'source'='chat' FROM (SELECT public.suggest_tech_series(public.t_lead(2)) r) x;
INSERT INTO results(name,ok) SELECT 'a technician with no chat starts at 1',
  r->>'number'='1' FROM (SELECT public.suggest_tech_series(public.t_lead(10)) r) x;
INSERT INTO results(name,ok) SELECT 'a chat with no numbers starts at 1',
  r->>'number'='1' FROM (SELECT public.suggest_tech_series(public.t_lead(13)) r) x;
INSERT INTO results(name,ok) SELECT 'no technician phone gives no suggestion',
  r->>'source'='none' AND r->>'number' IS NULL FROM (SELECT public.suggest_tech_series(public.t_lead(12)) r) x;

INSERT INTO results(name,ok) SELECT 'processor saves the number and exact schedule',
  r->>'tech_series_number'='5' AND r->'tech_message_schedule'->>'date'='2026-11-25'
  AND r->'tech_message_schedule'->>'start'='10:00' AND r->'tech_message_schedule'->>'end'='12:00'
  AND r->'duplicate_job_ids'='[]'::jsonb
  FROM (SELECT public.save_tech_series(public.t_lead(1),5,'555-010-0001','2026-11-25','10:00','12:00') r) x;
INSERT INTO results(name,ok) SELECT 'number stored; customer schedule and status untouched',
  tech_series_number=5 AND scheduled_date='2026-11-25' AND scheduled_time_start='10:00' AND status='job_done'
  AND customer_schedule_requirements='Keep the agreed schedule' FROM public.leads WHERE id=public.t_lead(1);
INSERT INTO results(name,ok) SELECT 'saved number is offered again', r->>'number'='5' AND r->>'source'='saved'
  FROM (SELECT public.suggest_tech_series(public.t_lead(1)) r) x;
INSERT INTO results(name,ok) SELECT 'saved numbers move the series on and are listed as used',
  r->>'number'='6' AND r->'used'='[{"number":5,"job_id":"TEST-1"}]'::jsonb FROM (SELECT public.suggest_tech_series(public.t_lead(3)) r) x;
SELECT public.save_tech_series(public.t_lead(1),5,'5550100001','2026-11-25','10:00','12:00');
INSERT INTO results(name,ok) SELECT 'a duplicate for the same technician saves and names the other job',
  r->'duplicate_job_ids'='["TEST-1"]'::jsonb FROM (SELECT public.save_tech_series(public.t_lead(3),5,'5550100001','2026-11-25','10:00','12:00') r) x;
INSERT INTO results(name,ok) SELECT 'the same number for another technician is not a duplicate',
  r->'duplicate_job_ids'='[]'::jsonb FROM (SELECT public.save_tech_series(public.t_lead(10),5,'5550100002','2026-11-25','10:00','12:00') r) x;

INSERT INTO results(name,ok) VALUES
 ('zero refused', public.t_err($q$SELECT public.save_tech_series(public.t_lead(4),0,'5550100001','2026-11-25','10:00','12:00')$q$)='22023'),
 ('over 9999 refused', public.t_err($q$SELECT public.save_tech_series(public.t_lead(4),10000,'5550100001','2026-11-25','10:00','12:00')$q$)='22023'),
 ('stale schedule refused', public.t_err($q$SELECT public.save_tech_series(public.t_lead(4),7,'5550100001','2026-11-25','11:00','12:00')$q$)='PT409'),
 ('stale technician refused', public.t_err($q$SELECT public.save_tech_series(public.t_lead(4),7,'5550100002','2026-11-25','10:00','12:00')$q$)='PT409'),
 ('missing technician phone refused', public.t_err($q$SELECT public.save_tech_series(public.t_lead(12),7,'','2026-11-25','10:00','12:00')$q$)='22023'),
 ('unknown lead refused', public.t_err($q$SELECT public.save_tech_series(public.t_lead(99),7,'5550100001','2026-11-25','10:00','12:00')$q$)='42501'),
 ('direct browser write refused', public.t_err($q$UPDATE public.leads SET tech_series_number=8 WHERE id=public.t_lead(4)$q$)='42501'),
 ('direct schedule-record write refused', public.t_err($q$UPDATE public.leads SET tech_message_schedule='{}' WHERE id=public.t_lead(4)$q$)='42501');

SELECT public.t_as(1);
INSERT INTO results(name,ok) SELECT 'admin can save', r->>'tech_series_number'='9'
  FROM (SELECT public.save_tech_series(public.t_lead(5),9,'5550100001','2026-11-25','10:00','12:00') r) x;
DO $$ DECLARE n int; BEGIN
  FOR n IN 3..6 LOOP
    PERFORM public.t_as(n);
    INSERT INTO results(name,ok) VALUES
     ('excluded role '||n||' cannot save', public.t_err($q$SELECT public.save_tech_series(public.t_lead(4),7,'5550100001','2026-11-25','10:00','12:00')$q$)='42501'),
     ('excluded role '||n||' cannot read suggestions', public.t_err($q$SELECT public.suggest_tech_series(public.t_lead(4))$q$)='42501');
  END LOOP;
END $$;
SELECT set_config('request.jwt.claim.sub','',false);
INSERT INTO results(name,ok) VALUES ('signed-out caller refused', public.t_err($q$SELECT public.suggest_tech_series(public.t_lead(4))$q$)='42501');

SELECT public.t_as(2);
UPDATE public.leads SET tech_number='+1 555 010 0001' WHERE id=public.t_lead(1);
INSERT INTO results(name,ok) SELECT 'reformatting the same phone keeps the number', tech_series_number=5 FROM public.leads WHERE id=public.t_lead(1);
UPDATE public.leads SET scheduled_time_start='11:00' WHERE id=public.t_lead(1);
INSERT INTO results(name,ok) SELECT 'a schedule change keeps the number and the schedule that was copied',
  tech_series_number=5 AND tech_message_schedule->>'start'='10:00' FROM public.leads WHERE id=public.t_lead(1);
UPDATE public.leads SET tech_number='5550100002' WHERE id=public.t_lead(1);
INSERT INTO results(name,ok) SELECT 'changing technician clears the number', tech_series_number IS NULL AND tech_message_schedule IS NULL
  FROM public.leads WHERE id=public.t_lead(1);
UPDATE public.leads SET tech_number=NULL WHERE id=public.t_lead(5);
INSERT INTO results(name,ok) SELECT 'removing the technician clears the number', tech_series_number IS NULL FROM public.leads WHERE id=public.t_lead(5);
RESET ROLE;

INSERT INTO results(name,ok) SELECT 'save audited once; an identical copy is not audited again', count(*)=1
  FROM public.activity_logs WHERE action='tech_series_saved' AND target_id=public.t_lead(1)::text;
INSERT INTO results(name,ok) SELECT 'cleared number kept in the activity log', count(*)=1 AND bool_and(details::jsonb->>'series_number'='5' AND user_name='processor')
  FROM public.activity_logs WHERE action='tech_series_cleared' AND target_id=public.t_lead(1)::text;
INSERT INTO results(name,ok) VALUES ('anon cannot execute', NOT has_function_privilege('anon','public.save_tech_series(uuid,integer,text,date,time,time)','EXECUTE')
  AND NOT has_function_privilege('anon','public.suggest_tech_series(uuid)','EXECUTE'));
SELECT name, CASE WHEN ok THEN 'PASS' ELSE 'FAIL' END AS result FROM results ORDER BY id;
