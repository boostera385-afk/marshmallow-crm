-- Disposable fixture only (copilot.sql). Synthetic writes, NEVER run on shared production.
BEGIN;
CREATE TEMP TABLE checks(name text,result text);
CREATE FUNCTION pg_temp.ok(name text, passed boolean) RETURNS void LANGUAGE sql AS $$
  INSERT INTO checks VALUES(name,CASE WHEN coalesce(passed,false) THEN 'PASS' ELSE 'FAIL' END) $$;
CREATE FUNCTION pg_temp.act_as(r text) RETURNS void LANGUAGE sql AS $$
  SELECT set_config('request.jwt.claim.sub',coalesce((SELECT user_id::text FROM public.user_roles WHERE role::text=r),''),true) $$;
-- The report as the authenticated role, or the SQLSTATE when refused.
CREATE FUNCTION pg_temp.report(r text, p_start timestamptz DEFAULT '2027-02-01Z', p_end timestamptz DEFAULT '2027-02-28Z') RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE answer jsonb;
BEGIN
  PERFORM pg_temp.act_as(r);
  SET LOCAL ROLE authenticated;
  BEGIN answer := public.get_lead_coverage_report(p_start,p_end);
  EXCEPTION WHEN OTHERS THEN answer := to_jsonb(SQLSTATE); END;
  RESET ROLE;
  RETURN answer;
END $$;
CREATE FUNCTION pg_temp.can(r text, section text) RETURNS boolean LANGUAGE plpgsql AS $$
BEGIN PERFORM pg_temp.act_as(r); RETURN public.copilot_nav_allowed(section); END $$;
CREATE FUNCTION pg_temp.grant_nav(r text, section text, allow boolean) RETURNS void LANGUAGE sql AS $$
  INSERT INTO public.navigation_permissions(user_id,nav_section,allowed) SELECT user_id,section,allow FROM public.user_roles WHERE role::text=r
  ON CONFLICT(user_id,nav_section) DO UPDATE SET allowed=excluded.allowed $$;

-- 1,200 leads: past the 1,000-row API cap, every fifth one in a status CS Admin cannot read.
INSERT INTO public.leads(id,job_id,status,customer_name,city,state,coverage_level,coverage_area_label,number_name,created_at)
SELECT gen_random_uuid(),'COV-'||n,(ARRAY['paid','partial_paid','cancelled','job_done','scammed'])[CASE WHEN n%5=0 THEN 1+(n/5)%5 END],
  'Synthetic','Dallas','TX',(ARRAY['good','normal','bad',NULL])[1+n%4],'Dallas, TX','Line A','2027-02-10Z'::timestamptz+n*interval '1 minute'
FROM generate_series(1,1200) n WHERE n%5=0
UNION ALL
SELECT gen_random_uuid(),'COV-'||n,'scheduled','Synthetic','Dallas','TX',(ARRAY['good','normal','bad',NULL])[1+n%4],'Dallas, TX','Line A','2027-02-10Z'::timestamptz+n*interval '1 minute'
FROM generate_series(1,1200) n WHERE n%5<>0;

SELECT pg_temp.ok('Admin gets every lead in the range', jsonb_array_length(pg_temp.report('admin'))=1200);
SELECT pg_temp.ok('CS Admin without Analytics is refused', pg_temp.report('cs_admin')='"42501"');
SELECT pg_temp.grant_nav(r,'analytics',true) FROM unnest(ARRAY['cs_admin','customer_service','processor','opr','opr_admin']) r;
SELECT pg_temp.ok('CS Admin with Analytics gets the same totals as Admin, hidden statuses included', pg_temp.report('cs_admin')=pg_temp.report('admin'));
SELECT pg_temp.ok(r||' is refused even with Analytics', pg_temp.report(r)='"42501"') FROM unnest(ARRAY['customer_service','processor','opr','opr_admin']) r;
SELECT pg_temp.ok('a signed-out caller is refused', pg_temp.report('nobody')='"42501"');
SELECT pg_temp.ok('no lead id, customer or status leaves the server',
  (SELECT array_agg(k ORDER BY k) FROM jsonb_object_keys(pg_temp.report('cs_admin')->0) k)=ARRAY['city','coverage_area_label','coverage_level','created_at','number_name','state']);
SELECT pg_temp.ok('the range is respected', jsonb_array_length(pg_temp.report('cs_admin','2027-02-10 00:01Z','2027-02-10 00:10Z'))=10);
SELECT pg_temp.ok('an empty range is an empty list', pg_temp.report('cs_admin','2001-01-01Z','2001-01-02Z')='[]');
SELECT pg_temp.ok('an inverted range is rejected', pg_temp.report('cs_admin','2027-03-01Z','2027-02-01Z')='"22023"');
SELECT pg_temp.grant_nav('cs_admin','analytics',false);
SELECT pg_temp.ok('a switched-off Analytics grant is refused', pg_temp.report('cs_admin')='"42501"');

SELECT pg_temp.grant_nav(r,'cancellation_requests',false) FROM unnest(ARRAY['cs_admin','processor']) r;
SELECT pg_temp.ok('Copilot: Cancellation Requests is fixed for CS Admin and Processor', pg_temp.can('cs_admin','cancellation_requests') AND pg_temp.can('processor','cancellation_requests'));
SELECT pg_temp.ok('Copilot: Cancellation Requests stays off for CS and Operators',
  NOT (pg_temp.can('customer_service','cancellation_requests') OR pg_temp.can('opr','cancellation_requests') OR pg_temp.can('opr_admin','cancellation_requests')));
SELECT pg_temp.ok('Copilot: other CS Admin sections are unchanged',
  pg_temp.can('cs_admin','leads') AND NOT pg_temp.can('cs_admin','payment_requests') AND NOT pg_temp.can('cs_admin','processor_board') AND NOT pg_temp.can('cs_admin','analytics'));
SELECT * FROM checks ORDER BY name;
ROLLBACK;
