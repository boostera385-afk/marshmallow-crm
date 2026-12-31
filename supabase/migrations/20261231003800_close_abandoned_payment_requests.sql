-- Defect: a lead could leave Paid Approval Pending through an ordinary status
-- change while its payment request stayed pending (LD-NXMQT4, 2026-12-29). The
-- leftover request then blocked every new payment ("already has a pending payment
-- request"), and Admins could neither approve nor decline it because review
-- required the lead to still be in payment_requested. Nobody could clear it.
--
-- Fix, server-side for every client:
--  1. Trigger leads_close_abandoned_payment_request: when a lead leaves
--     payment_requested outside a payment review, its pending request is closed as
--     rejected with a note, and audited as payment_request_closed, in the same
--     transaction. The status change itself is never blocked or altered.
--  2. payment_workflow: an Admin may decline a leftover request; the lead keeps its
--     current status. Approving one is still refused (PT409).
--  3. payment_workflow decides the request before updating the lead, so the
--     trigger never touches a request that is being approved or declined.
-- Everything else in payment_workflow is unchanged from 20261231003200. No RLS,
-- index, column or generated type change; no data repair; no UPDATE of leads
-- outside the existing workflow function. Donut has no payment flow.
--
-- Rollout: independent of the CRM publish, in either order. Idempotent.
-- Harness: supabase/tests/188_abandoned_payment_requests.sql (disposable Postgres
-- only, via scripts/test-atomic-payments-db.mjs), then the read-only
-- supabase/tests/189_abandoned_payment_requests_readonly.sql on production.
-- Rollback: DROP TRIGGER leads_close_abandoned_payment_request ON public.leads;
--   DROP FUNCTION marshmallow_private.close_abandoned_payment_request();
--   then re-run the payment_workflow function from 20261231003200. Requests already
--   closed stay closed; the Processor can submit them again.
BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE OR REPLACE FUNCTION marshmallow_private.payment_workflow(p jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE
  caller uuid := auth.uid();
  admin boolean := public.has_role(caller,'admin'::public.app_role);
  processor boolean := public.has_role(caller,'processor'::public.app_role);
  action text := p->>'action';
  operation_id uuid := (p->>'operationId')::uuid;
  v_lead_id uuid := (p->>'leadId')::uuid;
  request_id uuid := nullif(p->>'requestId','')::uuid;
  outcome text := p->>'requestType';
  decision text := p->>'decision';
  amount_paid numeric := nullif(p->>'amount','')::numeric;
  screenshot text := nullif(p->>'screenshotPath','');
  comment_text text := nullif(btrim(p->>'comment'),'');
  method text := nullif(p->>'paymentMethod','');
  actor_name text;
  l public.leads%rowtype;
  r public.lead_payment_requests%rowtype;
  prior marshmallow_private.payment_operations%rowtype;
  result jsonb;
  audit_action text;
  status_before text;
BEGIN
  IF caller IS NULL OR NOT coalesce(admin OR processor,false) THEN
    RAISE EXCEPTION 'Payment access denied' USING errcode='42501';
  END IF;
  IF action IS NULL OR action NOT IN ('create','direct','review') OR operation_id IS NULL
     OR v_lead_id IS NULL OR octet_length(p::text)>20000 THEN
    RAISE EXCEPTION 'Invalid payment operation' USING errcode='22023';
  END IF;
  IF (action='create' AND NOT processor) OR (action IN ('direct','review') AND NOT admin) THEN
    RAISE EXCEPTION 'Your role cannot perform this payment action' USING errcode='42501';
  END IF;
  -- NULL stays allowed so CRM tabs opened before this release can still save;
  -- the current CRM always requires a method.
  IF method IS NOT NULL AND method NOT IN ('zelle','venmo','cash_app','other') THEN
    RAISE EXCEPTION 'Choose Zelle, Venmo, Cash App or Other as the payment method' USING errcode='22023';
  END IF;
  -- Same operation serializes uncertain retries; every action then locks lead
  -- before request, including creation, so review/create cannot deadlock.
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('payment:'||operation_id::text,0));
  SELECT * INTO prior FROM marshmallow_private.payment_operations WHERE id=operation_id;
  IF found THEN
    IF prior.actor<>caller OR prior.payload<>p THEN
      RAISE EXCEPTION 'Payment operation ID already used with different details' USING errcode='PT409';
    END IF;
    RETURN prior.result;
  END IF;
  -- Admin and Processor are globally lead-scoped in the existing leads RLS;
  -- all other roles are rejected above. The public invoker also checks live RLS.
  SELECT * INTO l FROM public.leads WHERE id=v_lead_id FOR UPDATE;
  IF NOT found THEN RAISE EXCEPTION 'Lead unavailable' USING errcode='42501'; END IF;
  status_before := l.status;
  SELECT full_name INTO actor_name FROM public.profiles WHERE id=caller;
  actor_name := coalesce(actor_name,'Team member');

  IF action='review' THEN
    IF decision IS NULL OR decision NOT IN ('approved','rejected') OR request_id IS NULL THEN
      RAISE EXCEPTION 'Invalid payment review' USING errcode='22023';
    END IF;
    SELECT * INTO r FROM public.lead_payment_requests WHERE id=request_id AND lead_id=l.id FOR UPDATE;
    IF NOT found THEN RAISE EXCEPTION 'Payment request unavailable' USING errcode='42501'; END IF;
    IF r.status<>'pending' THEN
      RAISE EXCEPTION 'This payment request was already reviewed. Refresh the queue.' USING errcode='PT409';
    END IF;
    IF r.requested_by=caller THEN
      RAISE EXCEPTION 'You cannot approve or reject your own payment request' USING errcode='42501';
    END IF;
    -- A leftover request may only be declined: approving it would apply a payment
    -- to a lead the team has already moved on.
    IF decision='approved' AND l.status<>'payment_requested' THEN
      RAISE EXCEPTION 'Lead status changed after this request. Refresh and review it.' USING errcode='PT409';
    END IF;
    outcome := CASE WHEN decision='approved' THEN r.request_type
                    WHEN l.status='payment_requested' THEN r.previous_status
                    ELSE l.status END;
    amount_paid := r.amount;
    screenshot := r.screenshot_path;
    -- The requester's saved method wins. The Admin's choice only fills a request
    -- that was created before payment methods existed.
    method := coalesce(r.payment_method,method);
    IF outcome IS NULL OR (decision='approved' AND outcome NOT IN ('paid','partial_paid')) THEN
      RAISE EXCEPTION 'Invalid saved payment outcome' USING errcode='22023';
    END IF;
  ELSE
    IF l.status='paid' THEN RAISE EXCEPTION 'Paid is final' USING errcode='23514'; END IF;
    IF p->>'expectedStatus' IS DISTINCT FROM l.status THEN
      RAISE EXCEPTION 'Lead status changed. Refresh before recording payment.' USING errcode='PT409';
    END IF;
    IF outcome IS NULL OR outcome NOT IN ('paid','partial_paid') THEN
      RAISE EXCEPTION 'Invalid payment outcome' USING errcode='22023';
    END IF;
    IF EXISTS (SELECT 1 FROM public.lead_payment_requests WHERE lead_id=l.id AND status='pending') THEN
      RAISE EXCEPTION 'This lead already has a pending payment request. Review it first.' USING errcode='23505';
    END IF;
  END IF;
  IF action<>'review' OR decision='approved' THEN
    IF amount_paid IS NULL OR amount_paid<=0 OR amount_paid::text IN ('NaN','Infinity','-Infinity')
       OR trunc(amount_paid,2)<>amount_paid THEN
      RAISE EXCEPTION 'Enter a positive payment amount with at most two decimal places' USING errcode='22023';
    END IF;
  END IF;
  IF length(coalesce(comment_text,''))>4000 THEN
    RAISE EXCEPTION 'Payment comment is too long' USING errcode='22023';
  END IF;
  IF screenshot IS NOT NULL THEN
    IF NOT EXISTS (SELECT 1 FROM storage.objects WHERE bucket_id='lead-photos' AND name=screenshot) THEN
      RAISE EXCEPTION 'Selected payment screenshot is unavailable. Upload it again.' USING errcode='22023';
    END IF;
    IF action<>'review' AND (screenshot NOT LIKE (CASE WHEN action='create' THEN 'payment-requests/' ELSE 'payments/' END
       ||l.id::text||'/'||caller::text||'/'||operation_id::text||'/%')
       OR NOT EXISTS (SELECT 1 FROM storage.objects WHERE bucket_id='lead-photos' AND name=screenshot
                      AND (owner_id=caller::text OR owner=caller))) THEN
      RAISE EXCEPTION 'Selected payment screenshot is unavailable. Upload it again.' USING errcode='22023';
    END IF;
  END IF;

  -- Decide the request before moving the lead: once the lead leaves
  -- payment_requested, close_abandoned_payment_request closes whatever is pending.
  IF action='review' THEN
    UPDATE public.lead_payment_requests SET status=decision,reviewed_by=caller,reviewed_by_name=actor_name,
      reviewed_at=now(),review_note=comment_text,
      payment_method=CASE WHEN decision='approved' THEN method ELSE payment_method END WHERE id=r.id AND status='pending';
    IF NOT found THEN RAISE EXCEPTION 'Payment review was not applied' USING errcode='PT409'; END IF;
  END IF;

  IF action='create' THEN
    INSERT INTO public.lead_payment_requests(id,lead_id,previous_status,requested_by,requested_by_name,
      requested_by_role,request_type,amount,payment_method,screenshot_path,comment,status)
    VALUES(operation_id,l.id,l.status,caller,actor_name,'processor',outcome,amount_paid,method,screenshot,comment_text,'pending')
    RETURNING * INTO r;
    UPDATE public.leads SET status='payment_requested',cs_tag=NULL,last_edited_by=caller,
      last_edited_by_name=actor_name,updated_at=now(),last_edited_at=now() WHERE id=l.id;
    audit_action := 'payment_requested';
    result := jsonb_build_object('saved',true,'id',r.id,'status','payment_requested');
  ELSIF action='review' AND decision='rejected' THEN
    -- Declining a leftover request keeps the lead's current status.
    IF l.status='payment_requested' THEN
      UPDATE public.leads SET status=outcome,last_edited_by=caller,last_edited_by_name=actor_name,
        updated_at=now(),last_edited_at=now() WHERE id=l.id;
      IF NOT found THEN RAISE EXCEPTION 'Payment lead update was not applied' USING errcode='PT409'; END IF;
    END IF;
    audit_action := 'payment_rejected';
    result := jsonb_build_object('saved',true,'id',r.id,'status',outcome);
  ELSE
    UPDATE public.leads SET status=outcome,amount=amount_paid,payment_amount=amount_paid,
      payment_method=method,payment_screenshot_url=screenshot,cs_tag=NULL,last_edited_by=caller,last_edited_by_name=actor_name,
      updated_at=now(),last_edited_at=now() WHERE id=l.id;
    audit_action := CASE WHEN action='review' THEN 'payment_approved' ELSE 'payment_recorded' END;
    result := jsonb_build_object('saved',true,'id',coalesce(r.id,operation_id),'status',outcome);
  END IF;
  IF NOT found THEN RAISE EXCEPTION 'Payment lead update was not applied' USING errcode='PT409'; END IF;
  INSERT INTO public.activity_logs(user_id,user_name,action,target_type,target_id,details)
  VALUES(caller,actor_name,audit_action,'lead',l.id::text,jsonb_build_object(
    'operation_id',operation_id,'request_id',r.id,'job_id',l.job_id,'target_name',l.job_id,
    'request_type',CASE WHEN action='review' THEN r.request_type ELSE p->>'requestType' END,
    'amount',amount_paid,'payment_method',method,'screenshot_path',screenshot,'status_from',status_before,
    'status_to',result->>'status','review_note',comment_text)::text);
  INSERT INTO marshmallow_private.payment_operations(id,actor,payload,result)
    VALUES(operation_id,caller,p,result);
  RETURN result;
END $$;
REVOKE ALL ON FUNCTION marshmallow_private.payment_workflow(jsonb) FROM PUBLIC, anon;
GRANT USAGE ON SCHEMA marshmallow_private TO authenticated;
GRANT EXECUTE ON FUNCTION marshmallow_private.payment_workflow(jsonb) TO authenticated;

CREATE OR REPLACE FUNCTION marshmallow_private.close_abandoned_payment_request()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE
  v_actor uuid;
  v_name text;
  v_note text := format('Closed automatically: the lead was moved from Paid Approval Pending to %s.', NEW.status);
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
  FOR EACH ROW WHEN (OLD.status='payment_requested' AND NEW.status IS DISTINCT FROM OLD.status)
  EXECUTE FUNCTION marshmallow_private.close_abandoned_payment_request();

COMMIT;
