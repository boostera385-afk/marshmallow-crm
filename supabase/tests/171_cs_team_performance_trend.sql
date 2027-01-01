-- WRITE-BASED, disposable fixture only; never run on shared production.
-- Behavioral checks for 20261231004000_cs_team_performance_trend.sql and
-- 20261231004100_cs_team_performance_tech_conversate.sql.
-- Run with scripts/test-cs-team-performance-db.mjs.
BEGIN;
CREATE TEMP TABLE trend_checks(name text,result text);
GRANT ALL ON trend_checks TO authenticated;
CREATE FUNCTION pg_temp.check_trend(name text,ok boolean) RETURNS void LANGUAGE sql AS $$
  INSERT INTO trend_checks VALUES(name,CASE WHEN ok THEN 'PASS' ELSE 'FAIL' END)
$$;
-- Synthetic team: admin A, CS B (granted), CS C (Analytics only), CS Admin D, CS F (denied override).
INSERT INTO public.user_roles VALUES
 ('71000000-0000-4000-8000-00000000000a','admin'),('71000000-0000-4000-8000-00000000000b','customer_service'),
 ('71000000-0000-4000-8000-00000000000c','customer_service'),('71000000-0000-4000-8000-00000000000d','cs_admin'),
 ('71000000-0000-4000-8000-00000000000f','customer_service');
INSERT INTO public.profiles VALUES ('71000000-0000-4000-8000-00000000000b','Bea'),('71000000-0000-4000-8000-00000000000c','Cal'),('71000000-0000-4000-8000-00000000000d','Dee');
INSERT INTO public.navigation_permissions(user_id,nav_section,allowed) VALUES
 ('71000000-0000-4000-8000-00000000000b','cs_team_performance',true),('71000000-0000-4000-8000-00000000000c','analytics',true),
 ('71000000-0000-4000-8000-00000000000f','cs_team_performance',false);
INSERT INTO public.leads(status,created_by,created_at) VALUES
 ('paid','71000000-0000-4000-8000-00000000000b','2026-10-10 12:00Z'),('needs_quote','71000000-0000-4000-8000-00000000000b','2026-10-11 12:00Z'),
 ('scheduled','71000000-0000-4000-8000-00000000000b','2026-11-10 12:00Z'),('cancelled','71000000-0000-4000-8000-00000000000c','2026-11-11 12:00Z'),
 ('cancellation_requested','71000000-0000-4000-8000-00000000000d','2026-11-12 12:00Z'),
 -- 02:00 UTC on 1 November is still 31 October in New York.
 ('job_done','71000000-0000-4000-8000-00000000000d','2026-11-01 02:00Z'),
 ('paid','71000000-0000-4000-8000-00000000000a','2026-11-10 12:00Z'),('paid','71000000-0000-4000-8000-00000000000b','2026-01-01 12:00Z');
CREATE FUNCTION pg_temp.as_user(id text) RETURNS void LANGUAGE sql AS $$ SELECT set_config('request.jwt.claim.sub',id,true) $$;
CREATE FUNCTION pg_temp.trend(tz text) RETURNS text[] LANGUAGE sql AS $$
  SELECT array_agg(to_char(month,'YYYY-MM')||' '||member_name||':'||total_added||'/'||engaged||'/'||scheduled||'/'||completed||'/'||cancelled ORDER BY month,member_name)
  FROM public.cs_team_performance_trend('2026-10-01 04:00Z','2026-11-30 12:00Z',tz)
$$;
CREATE FUNCTION pg_temp.denied(id text, s timestamptz, e timestamptz, tz text, code text) RETURNS boolean LANGUAGE plpgsql AS $$
BEGIN
  PERFORM set_config('request.jwt.claim.sub',id,true);
  PERFORM * FROM public.cs_team_performance_trend(s,e,tz);
  RETURN false;
EXCEPTION WHEN OTHERS THEN RETURN SQLSTATE = code;
END $$;
SET LOCAL ROLE authenticated;
SELECT pg_temp.as_user('71000000-0000-4000-8000-00000000000b');
SELECT pg_temp.check_trend('1 a granted CS user gets every member per month, in the viewer''s time zone',
  pg_temp.trend('America/New_York') = ARRAY['2026-10 Bea:2/1/1/1/0','2026-10 Dee:1/1/1/1/0','2026-11 Bea:1/1/1/0/0','2026-11 Cal:1/1/0/0/1','2026-11 Dee:1/1/0/0/0']);
SELECT pg_temp.check_trend('2 the time zone moves a lead near midnight to its own month',
  pg_temp.trend('UTC') = ARRAY['2026-10 Bea:2/1/1/1/0','2026-11 Bea:1/1/1/0/0','2026-11 Cal:1/1/0/0/1','2026-11 Dee:2/2/1/1/0']);
SELECT pg_temp.check_trend('3 monthly rows add up to the CS Team Performance report',
  (SELECT array_agg(x ORDER BY x) FROM (SELECT member_id||':'||sum(total_added)||'/'||sum(engaged)||'/'||sum(scheduled)||'/'||sum(completed)||'/'||sum(cancelled) x
    FROM public.cs_team_performance_trend('2026-10-01 04:00Z','2026-11-30 12:00Z','America/New_York') GROUP BY member_id) t)
  = (SELECT array_agg(x ORDER BY x) FROM (SELECT member_id||':'||total_added||'/'||engaged||'/'||scheduled||'/'||completed||'/'||cancelled x
    FROM public.cs_team_performance('2026-10-01 04:00Z','2026-11-30 12:00Z')) r));
SELECT pg_temp.check_trend('4 the grant does not open other members'' lead rows', (SELECT count(*) FROM public.leads) = 4);
SELECT pg_temp.as_user('71000000-0000-4000-8000-00000000000a');
SELECT pg_temp.check_trend('5 admin is allowed without a grant', cardinality(pg_temp.trend('UTC')) = 4);
SELECT pg_temp.check_trend('6 denied: Analytics-only grant, denied override, or signed out',
  pg_temp.denied('71000000-0000-4000-8000-00000000000c','2026-10-01','2026-11-01','UTC','42501')
  AND pg_temp.denied('71000000-0000-4000-8000-00000000000f','2026-10-01','2026-11-01','UTC','42501')
  AND pg_temp.denied('','2026-10-01','2026-11-01','UTC','42501'));
SELECT pg_temp.check_trend('7 reversed, oversized, missing or unknown inputs are rejected',
  pg_temp.denied('71000000-0000-4000-8000-00000000000a','2026-11-01','2026-10-01','UTC','22023')
  AND pg_temp.denied('71000000-0000-4000-8000-00000000000a','2020-01-01','2026-10-01','UTC','22023')
  AND pg_temp.denied('71000000-0000-4000-8000-00000000000a','2026-10-01','2026-11-01',NULL,'22023')
  AND pg_temp.denied('71000000-0000-4000-8000-00000000000a','2026-10-01','2026-11-30','Not/AZone','22023'));
RESET ROLE;
SELECT pg_temp.check_trend('8 anon cannot execute it', NOT has_function_privilege('anon','public.cs_team_performance_trend(timestamptz,timestamptz,text)','EXECUTE')
  AND has_function_privilege('authenticated','public.cs_team_performance_trend(timestamptz,timestamptz,text)','EXECUTE'));
INSERT INTO public.leads(status,created_by,created_at) VALUES ('tech_conversate_cx','71000000-0000-4000-8000-00000000000c','2026-12-10 12:00Z');
SELECT pg_temp.as_user('71000000-0000-4000-8000-00000000000a');
SELECT pg_temp.check_trend('9 Tech Conversate Cx counts as Scheduled in its month',
  (SELECT array_agg(total_added||'/'||engaged||'/'||scheduled||'/'||completed) FROM public.cs_team_performance_trend('2026-12-01','2026-12-31','UTC')) = ARRAY['1/1/1/0']);
SELECT * FROM trend_checks ORDER BY name;
ROLLBACK;
