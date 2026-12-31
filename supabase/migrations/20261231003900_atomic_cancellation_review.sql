-- Defects:
--  1. Rejecting a cancellation requested from Paid Approval Pending or Partial Paid
--     could never restore the lead: payment_rpc_guard refuses those statuses from a
--     browser write, and the request had already been saved as rejected.
--  2. Reviews were two separate browser writes (request, then lead), so a failure in
--     between closed the request and stranded the lead in cancellation_requested
--     (LD-X97FBL and LD-VAXUFA, approved 2026-11-24, never cancelled).
--
-- Fix, server-side:
--  1. marshmallow_private.cancellation_review decides the request, moves the lead and
--     writes the audit row in one transaction. Reached through the existing
--     public.workflow_requests(jsonb) transport as kind 'cancellation', so generated
--     types do not change. Roles are the existing ones: Admin reviews everything;
--     Processor reviews Customer Service and CS Admin requests.
--  2. previous_status is written by the browser, so it cannot grant a payment status:
--     Partial Paid is restored only by an Admin (enforce_paid_status_rules), and Paid
--     Approval Pending only while its payment request is still pending.
--  3. close_abandoned_payment_request keeps a payment request pending while its lead
--     is in cancellation review, and closes it once the lead leaves both statuses.
--
-- No RLS, index, column or generated type change; no data repair. The old browser
-- writes keep working for tabs opened before the CRM release.
-- Rollout: apply BEFORE publishing the matching CRM, whose reviews need kind
-- 'cancellation'. Idempotent. Harness: supabase/tests/192_atomic_cancellation_review.sql
-- (disposable Postgres only, via scripts/test-atomic-payments-db.mjs), then the
-- read-only supabase/tests/193_atomic_cancellation_review_readonly.sql on production.
-- Rollback: revert the CRM first. Re-run public.workflow_requests from 20261231000000
-- and the close_abandoned_payment_request function and trigger from 20261231003800,
-- then DROP FUNCTION marshmallow_private.cancellation_review(jsonb).
BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE OR REPLACE FUNCTION marshmallow_private.cancellation_review(p jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE
  caller uuid := auth.uid();
  admin boolean := public.has_role(caller,'admin'::public.app_role);
  processor boolean := public.has_role(caller,'processor'::public.app_role);
  decision text := p->>'decision';
  request_id uuid := nullif(p->>'requestId','')::uuid;
  note text := nullif(btrim(p->>'comment'),'');
  actor_name text;
  target text;
  l public.leads%rowtype;
  r public.lead_cancellation_requests%rowtype;
BEGIN
  IF caller IS NULL OR NOT coalesce(admin OR processor,false) THEN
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
  IF NOT admin AND r.requested_by_role NOT IN ('customer_service','cs_admin') THEN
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

CREATE OR REPLACE FUNCTION public.workflow_requests(p_input jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
BEGIN
  IF p_input->>'kind' IN ('payment','cancellation') THEN
    IF NOT EXISTS(SELECT 1 FROM public.leads WHERE id=(p_input->>'leadId')::uuid) THEN
      RAISE EXCEPTION 'Lead outside your access scope' USING errcode='42501';
    END IF;
    IF p_input->>'kind'='cancellation' THEN
      RETURN marshmallow_private.cancellation_review(p_input);
    END IF;
    RETURN marshmallow_private.payment_workflow(p_input);
  END IF;
  -- Existing CX/Tech contract is preserved verbatim.
  IF p_input->>'action'='create' AND NOT EXISTS(SELECT 1 FROM public.leads WHERE id=(p_input->>'leadId')::uuid) THEN
    RAISE EXCEPTION 'Lead outside your access scope' USING errcode='42501';
  END IF;
  RETURN marshmallow_private.workflow_requests(p_input);
END $$;
REVOKE ALL ON FUNCTION public.workflow_requests(jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.workflow_requests(jsonb) TO authenticated;

-- Function body unchanged from 20261231003800 except the note's source status.
CREATE OR REPLACE FUNCTION marshmallow_private.close_abandoned_payment_request()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE
  v_actor uuid;
  v_name text;
  v_note text := format('Closed automatically: the lead was moved from %s to %s.', OLD.status, NEW.status);
  r public.lead_payment_requests%rowtype;
BEGIN
  SELECT id, full_name INTO v_actor, v_name FROM public.profiles WHERE id=auth.uid();
  v_name := coalesce(v_name,'System');
  -- At most one row: payment_request_one_pending_per_lead.
  UPDATE public.lead_payment_requests SET status='rejected',reviewed_by=v_actor,reviewed_by_name=v_name,
    reviewed_at=now(),review_note=v_note WHERE lead_id=NEW.id AND status='pending'
  RETURNING * INTO r;
  IF found THEN
    INSERT INTO public.activity_logs(user_id,user_name,action,target_type,target_id,details)
    VALUES(v_actor,v_name,'payment_request_closed','lead',NEW.id::text,jsonb_build_object(
      'request_id',r.id,'job_id',NEW.job_id,'target_name',NEW.job_id,'request_type',r.request_type,
      'amount',r.amount,'payment_method',r.payment_method,'status_from',OLD.status,'status_to',NEW.status,
      'review_note',v_note)::text);
  END IF;
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION marshmallow_private.close_abandoned_payment_request() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS leads_close_abandoned_payment_request ON public.leads;
CREATE TRIGGER leads_close_abandoned_payment_request AFTER UPDATE ON public.leads
  FOR EACH ROW WHEN (OLD.status IN ('payment_requested','cancellation_requested')
    AND NEW.status NOT IN ('payment_requested','cancellation_requested'))
  EXECUTE FUNCTION marshmallow_private.close_abandoned_payment_request();

COMMIT;
