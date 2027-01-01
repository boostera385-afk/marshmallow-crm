-- Purpose (Issues & Requests #18): CS Admin works the Lead Cancellation Requests queue
-- and reads the Lead Coverage & Sources report.
--
--  1. cancellation_review: CS Admin may decide requests raised by Customer Service,
--     never their own, a CS Admin's or a Processor's. Admin and Processor unchanged.
--     The Paid / Partial Paid rules are unchanged: only an Admin restores Partial Paid.
--  2. notify_request_created: CS Admin is alerted for the requests they can decide.
--  3. copilot_nav_allowed: Cancellation Requests is included with the CS Admin role,
--     matching src/lib/access.ts.
--  4. get_lead_coverage_report (new, read-only): leads RLS hides Paid, Partial Paid,
--     Cancelled, Job Done and Scammed leads from CS Admin, so reading leads directly
--     would under-count. This returns every lead in the range to Admin, and to CS Admin
--     with the Analytics grant, as date, coverage, area and phone line only: no lead
--     id, customer, status or technician. One response replaces one read per 1,000 leads
--     and uses idx_leads_created_at_id_desc.
--
-- No RLS, index, column or data change. 1-3 keep the deployed bodies otherwise verbatim.
-- Rollout: apply BEFORE publishing the matching CRM, then regenerate types. Idempotent.
-- Harness: supabase/tests/220 (reviews), 221 (coverage, Copilot access) and 222 (alerts), disposable
-- Postgres only, via scripts/test-cs-admin-access-db.mjs; then the read-only
-- supabase/tests/223_cs_admin_access_readonly.sql on production.
-- Rollback: at the end of this file.
BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE OR REPLACE FUNCTION marshmallow_private.cancellation_review(p jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE
  caller uuid := auth.uid();
  admin boolean := public.has_role(caller,'admin'::public.app_role);
  processor boolean := public.has_role(caller,'processor'::public.app_role);
  cs_admin boolean := public.has_role(caller,'cs_admin'::public.app_role);
  decision text := p->>'decision';
  request_id uuid := nullif(p->>'requestId','')::uuid;
  note text := nullif(btrim(p->>'comment'),'');
  actor_name text;
  target text;
  l public.leads%rowtype;
  r public.lead_cancellation_requests%rowtype;
BEGIN
  IF caller IS NULL OR NOT coalesce(admin OR processor OR cs_admin,false) THEN
    RAISE EXCEPTION 'You do not have permission to review this cancellation request' USING errcode='42501';
  END IF;
  IF request_id IS NULL OR decision IS NULL OR decision NOT IN ('approved','rejected') OR length(coalesce(note,''))>4000 THEN
    RAISE EXCEPTION 'Invalid cancellation review' USING errcode='22023';
  END IF;
  -- Lead before request, the same lock order as payment_workflow.
  SELECT * INTO l FROM public.leads WHERE id=(p->>'leadId')::uuid FOR UPDATE;
  IF NOT found THEN RAISE EXCEPTION 'Lead unavailable' USING errcode='42501'; END IF;
  SELECT * INTO r FROM public.lead_cancellation_requests WHERE id=request_id AND lead_id=l.id FOR UPDATE;
  IF NOT found THEN RAISE EXCEPTION 'Cancellation request unavailable' USING errcode='42501'; END IF;
  -- requested_by_role is written by the browser, so CS Admin is also refused by user id
  -- on a request they raised themselves.
  IF NOT (admin
      OR (processor AND r.requested_by_role IN ('customer_service','cs_admin'))
      OR (cs_admin AND r.requested_by_role='customer_service' AND r.requested_by IS DISTINCT FROM caller)) THEN
    RAISE EXCEPTION 'You do not have permission to review this cancellation request' USING errcode='42501';
  END IF;
  IF r.status<>'pending' THEN
    -- A retry after a lost response gets the saved outcome, not an error.
    IF r.status=decision AND r.reviewed_by=caller THEN
      RETURN jsonb_build_object('saved',true,'id',r.id,'status',l.status);
    END IF;
    RAISE EXCEPTION 'This cancellation request was already reviewed. Refresh the page.' USING errcode='PT409';
  END IF;

  IF decision='approved' THEN
    target := 'cancelled';
  ELSIF l.status<>'cancellation_requested' THEN
    target := l.status; -- The team already moved the lead on; keep that status.
  ELSIF r.previous_status IN ('cancelled','cancellation_requested') THEN
    target := 'waiting_complete_details';
  ELSIF r.previous_status='payment_requested' AND NOT EXISTS(
      SELECT 1 FROM public.lead_payment_requests WHERE lead_id=l.id AND status='pending') THEN
    -- Its payment request was decided meanwhile: go back to where that one started.
    SELECT q.previous_status INTO target FROM public.lead_payment_requests q
      WHERE q.lead_id=l.id ORDER BY q.created_at DESC LIMIT 1;
    IF target IS NULL OR target IN ('payment_requested','paid','partial_paid','cancelled','cancellation_requested') THEN
      target := 'payment_pending';
    END IF;
  ELSE
    target := r.previous_status;
  END IF;
  IF target='paid' AND l.status<>'paid' THEN
    RAISE EXCEPTION 'A cancellation review cannot mark a lead paid. Use the payment workflow.' USING errcode='42501';
  END IF;
  IF target='partial_paid' AND l.status<>'partial_paid' AND NOT admin THEN
    RAISE EXCEPTION 'This lead was Partial Paid. Ask an Admin to reject this cancellation.' USING errcode='42501';
  END IF;

  SELECT full_name INTO actor_name FROM public.profiles WHERE id=caller;
  actor_name := coalesce(actor_name,'Team member');
  UPDATE public.lead_cancellation_requests SET status=decision,reviewed_by=caller,reviewed_by_name=actor_name,
    reviewed_at=now(),review_note=note WHERE id=r.id;
  IF decision='approved' THEN
    UPDATE public.leads SET status=target,cs_tag=NULL,
      cancellation_reason=nullif(concat_ws(E'\n','Comment: '||nullif(r.comment,''),'Proof: '||nullif(r.proof,''),
        'Proof image: '||nullif(r.proof_image_path,'')),''),
      last_edited_by=caller,last_edited_by_name=actor_name,updated_at=now(),last_edited_at=now() WHERE id=l.id;
  ELSIF target IS DISTINCT FROM l.status THEN
    UPDATE public.leads SET status=target,last_edited_by=caller,last_edited_by_name=actor_name,
      updated_at=now(),last_edited_at=now() WHERE id=l.id;
  END IF;
  INSERT INTO public.activity_logs(user_id,user_name,action,target_type,target_id,details)
  VALUES(caller,actor_name,'cancellation_'||decision,'lead',l.id::text,jsonb_build_object(
    'request_id',r.id,'target_name',l.job_id,'customer_name',l.customer_name,'job_id',l.job_id,
    'requested_by_role',r.requested_by_role,'comment',r.comment,'proof',r.proof,'review_note',note,
    'status_from',l.status,'status_to',target,
    'message',format('%s %s the cancellation of "%s".',actor_name,decision,coalesce(l.customer_name,l.job_id)))::text);
  RETURN jsonb_build_object('saved',true,'id',r.id,'status',target);
END $$;
REVOKE ALL ON FUNCTION marshmallow_private.cancellation_review(jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION marshmallow_private.cancellation_review(jsonb) TO authenticated;

CREATE OR REPLACE FUNCTION marshmallow_private.notify_request_created() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  lead_name text;
BEGIN
  IF NEW.status IS DISTINCT FROM 'pending' THEN
    RETURN NULL;
  END IF;
  SELECT customer_name INTO lead_name FROM public.leads WHERE id = NEW.lead_id;
  IF TG_TABLE_NAME = 'lead_cancellation_requests' THEN
    PERFORM marshmallow_private.notify_lead(
      marshmallow_private.users_with_roles(CASE NEW.requested_by_role
        WHEN 'processor' THEN ARRAY['admin']
        WHEN 'customer_service' THEN ARRAY['admin', 'processor', 'cs_admin']
        ELSE ARRAY['admin', 'processor'] END),
      NEW.lead_id, 'cancellation_request', 'Lead cancellation request', format('%s needs cancellation approval', lead_name),
      NEW.requested_by, NEW.id);
  ELSE
    PERFORM marshmallow_private.notify_lead(marshmallow_private.users_with_roles(ARRAY['admin']),
      NEW.lead_id, 'paid_approval_request', 'Paid approval request', format('%s needs Paid approval', lead_name),
      NEW.requested_by, NEW.id);
  END IF;
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION marshmallow_private.notify_request_created() FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.copilot_nav_allowed(p_section text) RETURNS boolean
LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path='' AS $$
DECLARE r text:=public.copilot_caller_role(); override_value boolean;
BEGIN
 IF r IS NULL THEN RETURN false; END IF;
 IF r='admin' THEN RETURN true; END IF;
 -- Fixed gates precede arbitrary per-user navigation overrides, as in AuthContext.
 IF p_section='processor_board' THEN RETURN r='processor'; END IF;
 IF p_section='cx_updates' THEN RETURN r IN ('processor','cs_admin','customer_service'); END IF;
 IF p_section IN ('payment_requests','optimization','crm_updates','activity_logs') THEN RETURN false; END IF;
 IF p_section='settings' THEN RETURN r='cs_admin' AND COALESCE((SELECT can_manage_users FROM public.profiles WHERE id=auth.uid()),false); END IF;
 IF p_section='quote_pending_requests' THEN RETURN COALESCE((SELECT is_quotation_master FROM public.profiles WHERE id=auth.uid()),false); END IF;
 IF p_section='ai_assistance' THEN RETURN r IN ('cs_admin','customer_service'); END IF;
 IF p_section='cancellation_requests' AND r IN ('processor','cs_admin') THEN RETURN true; END IF;
 SELECT allowed INTO override_value FROM public.navigation_permissions WHERE user_id=auth.uid() AND nav_section=p_section;
 RETURN COALESCE(override_value, CASE
  WHEN r='processor' THEN p_section IN ('leads','schedule','cancellation_requests','map_view','technicians')
  WHEN r='customer_service' THEN p_section IN ('leads','schedule','quote_approval_requests','ai_assistance')
  WHEN r='cs_admin' THEN p_section IN ('leads','schedule','quote_approval_requests','urgent_review_requests','ai_assistance')
  ELSE p_section='leads' END);
END; $$;
REVOKE ALL ON FUNCTION public.copilot_nav_allowed(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.copilot_nav_allowed(text) TO authenticated;

CREATE OR REPLACE FUNCTION public.get_lead_coverage_report(p_start timestamptz, p_end timestamptz)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  caller uuid := auth.uid();
BEGIN
  IF caller IS NULL OR NOT (
    public.has_role(caller, 'admin'::public.app_role)
    OR (public.has_role(caller, 'cs_admin'::public.app_role) AND EXISTS (
      SELECT 1 FROM public.navigation_permissions
       WHERE user_id = caller AND nav_section = 'analytics' AND allowed))
  ) THEN
    RAISE EXCEPTION 'You do not have access to the Lead Coverage report' USING ERRCODE = '42501';
  END IF;
  IF p_start IS NULL OR p_end IS NULL OR p_start > p_end THEN
    RAISE EXCEPTION 'Choose a valid date range' USING ERRCODE = '22023';
  END IF;
  -- One json value, so PostgREST's 1,000-row cap cannot truncate the totals.
  RETURN (
    SELECT coalesce(jsonb_agg(jsonb_build_object(
      'created_at', l.created_at, 'coverage_level', l.coverage_level,
      'coverage_area_label', l.coverage_area_label, 'city', l.city, 'state', l.state,
      'number_name', l.number_name) ORDER BY l.created_at DESC, l.id DESC), '[]'::jsonb)
      FROM public.leads l
     WHERE l.created_at >= p_start AND l.created_at <= p_end);
END $$;
REVOKE ALL ON FUNCTION public.get_lead_coverage_report(timestamptz, timestamptz) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_lead_coverage_report(timestamptz, timestamptz) TO authenticated;

COMMIT;

-- Rollback (no data is touched). Revert and publish the CRM first, then re-run only these
-- function definitions from their earlier migrations, keeping their grants:
--   marshmallow_private.cancellation_review(jsonb)        20261231003900_atomic_cancellation_review.sql
--   marshmallow_private.notify_request_created()          20261207000000_notification_server_sender.sql
--   public.copilot_nav_allowed(text)                      20261015060558_copilot_current_feature_access.sql
-- and:
--   DROP FUNCTION IF EXISTS public.get_lead_coverage_report(timestamptz, timestamptz);
