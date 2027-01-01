-- Disposable fixture only. Synthetic writes, NEVER run on shared production.
-- Reviews run as the authenticated role, so leads RLS and grants apply as in the CRM.
BEGIN;
CREATE TEMP TABLE checks(name text,result text);
GRANT ALL ON checks TO authenticated;
CREATE FUNCTION pg_temp.lead_id(n integer) RETURNS uuid LANGUAGE sql AS $$
  SELECT ('18000000-0000-4000-9000-'||lpad(n::text,12,'0'))::uuid $$;
CREATE FUNCTION pg_temp.request_id(n integer) RETURNS uuid LANGUAGE sql AS $$
  SELECT ('22000000-0000-4000-b000-'||lpad(n::text,12,'0'))::uuid $$;
CREATE FUNCTION pg_temp.user_id(n integer) RETURNS uuid LANGUAGE sql AS $$
  SELECT ('18000000-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid $$;
CREATE FUNCTION pg_temp.ok(name text, passed boolean) RETURNS void LANGUAGE sql AS $$
  INSERT INTO checks VALUES(name,CASE WHEN coalesce(passed,false) THEN 'PASS' ELSE 'FAIL' END) $$;
-- Returns the saved status, or the SQLSTATE when refused.
CREATE FUNCTION pg_temp.review(who integer, n integer, decision text) RETURNS text LANGUAGE plpgsql AS $$
DECLARE answer text;
BEGIN
  PERFORM set_config('request.jwt.claim.sub',pg_temp.user_id(who)::text,true);
  SET LOCAL ROLE authenticated;
  BEGIN
    answer := public.workflow_requests(jsonb_build_object('kind','cancellation','action','review',
      'leadId',pg_temp.lead_id(n),'requestId',pg_temp.request_id(n),'decision',decision))->>'status';
  EXCEPTION WHEN OTHERS THEN answer := SQLSTATE;
  END;
  RESET ROLE;
  RETURN answer;
END $$;
CREATE FUNCTION pg_temp.state(n integer) RETURNS text LANGUAGE sql AS $$
  SELECT l.status||'/'||r.status FROM public.leads l JOIN public.lead_cancellation_requests r ON r.lead_id=l.id
   WHERE r.id=pg_temp.request_id(n) $$;

-- Production's CS Admin lead scope.
CREATE POLICY cs_admin_scope ON public.leads FOR SELECT TO authenticated USING (
  public.has_role(auth.uid(),'cs_admin') AND status NOT IN ('paid','partial_paid','cancelled','job_done','scammed'));
INSERT INTO public.leads(id,job_id,customer_name,status)
  SELECT pg_temp.lead_id(n),'CSA-'||n,'Synthetic '||n,'cancellation_requested' FROM generate_series(101,111) n;
-- 1 admin, 2 processor, 3 customer_service, 4 cs_admin, 5 opr, 6 opr_admin
INSERT INTO public.lead_cancellation_requests(id,lead_id,previous_status,requested_by,requested_by_role,comment)
  SELECT pg_temp.request_id(n),pg_temp.lead_id(n),previous,pg_temp.user_id(asker),by_role,'Customer changed plans'
  FROM (VALUES (101,'waiting_customer_response',3,'customer_service'),(102,'quote_updated',3,'customer_service'),
    (103,'scheduled',4,'cs_admin'),(104,'scheduled',2,'processor'),(105,'scheduled',4,'customer_service'),
    (106,'partial_paid',3,'customer_service'),(107,'paid',3,'customer_service'),(108,'scheduled',3,'customer_service'),
    (109,'scheduled',3,'customer_service'),(110,'scheduled',4,'cs_admin'),(111,'scheduled',3,'customer_service')) v(n,previous,asker,by_role);

SELECT pg_temp.ok('CS Admin approves a CS request', pg_temp.review(4,101,'approved')='cancelled' AND pg_temp.state(101)='cancelled/approved');
SELECT pg_temp.ok('the reason, reviewer and audit row are saved',
  (SELECT cancellation_reason='Comment: Customer changed plans' FROM public.leads WHERE id=pg_temp.lead_id(101))
  AND (SELECT reviewed_by=pg_temp.user_id(4) FROM public.lead_cancellation_requests WHERE id=pg_temp.request_id(101))
  AND (SELECT count(*)=1 FROM public.activity_logs WHERE action='cancellation_approved' AND user_id=pg_temp.user_id(4) AND target_id=pg_temp.lead_id(101)::text));
SELECT pg_temp.ok('CS Admin declines a CS request and the previous status returns', pg_temp.review(4,102,'rejected')='quote_updated' AND pg_temp.state(102)='quote_updated/rejected');
SELECT pg_temp.ok('CS Admin cannot decide a CS Admin request', pg_temp.review(4,103,'approved')='42501' AND pg_temp.state(103)='cancellation_requested/pending');
SELECT pg_temp.ok('CS Admin cannot decide a Processor request', pg_temp.review(4,104,'approved')='42501' AND pg_temp.state(104)='cancellation_requested/pending');
SELECT pg_temp.ok('CS Admin cannot decide their own request mislabelled as CS', pg_temp.review(4,105,'approved')='42501' AND pg_temp.state(105)='cancellation_requested/pending');
SELECT pg_temp.ok('CS Admin cannot restore Partial Paid', pg_temp.review(4,106,'rejected')='42501' AND pg_temp.state(106)='cancellation_requested/pending');
SELECT pg_temp.ok('CS Admin cannot mark a lead paid', pg_temp.review(4,107,'rejected')='42501' AND pg_temp.state(107)='cancellation_requested/pending');
SELECT pg_temp.ok('CS, Operator and OPR Admin still cannot decide',
  pg_temp.review(3,108,'approved')='42501' AND pg_temp.review(5,108,'approved')='42501' AND pg_temp.review(6,108,'approved')='42501'
  AND pg_temp.state(108)='cancellation_requested/pending');
SELECT pg_temp.ok('Processor still decides CS and CS Admin requests', pg_temp.review(2,109,'approved')='cancelled' AND pg_temp.review(2,110,'approved')='cancelled');
SELECT pg_temp.ok('Processor still cannot decide a Processor request', pg_temp.review(2,104,'approved')='42501');
SELECT pg_temp.ok('Admin still decides a Processor request', pg_temp.review(1,104,'approved')='cancelled');
SELECT pg_temp.ok('a request already decided by someone else is a conflict', pg_temp.review(2,111,'rejected')='scheduled' AND pg_temp.review(4,111,'approved')='PT409' AND pg_temp.state(111)='scheduled/rejected');
SELECT * FROM checks ORDER BY name;
ROLLBACK;
