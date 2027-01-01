-- Purpose: the Scheduled count in CS Team Performance and the Performance Graph left
-- out leads in 'tech_conversate_cx' (added by 20261231002900, between Scheduled and
-- Job in Progress). A lead therefore dropped out of Scheduled while the technician and
-- customer were talking, and team-wide numbers differed from the report built from
-- readable leads, which already counts it (src/lib/cs-team-performance.ts).
-- Only that status list changes, in both functions. Result columns, caller check,
-- SECURITY DEFINER with empty search_path and grants are unchanged (CREATE OR REPLACE
-- keeps grants). No table, RLS, policy, index or data change. Idempotent.
-- Harnesses: 170/171 via scripts/test-cs-team-performance-db.mjs.
BEGIN;
CREATE OR REPLACE FUNCTION public.cs_team_performance(p_start timestamptz, p_end timestamptz)
RETURNS TABLE(member_id uuid, member_name text, member_role text, total_added bigint, engaged bigint, scheduled bigint, completed bigint, cancelled bigint)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
#variable_conflict use_column
BEGIN
  IF auth.uid() IS NULL OR NOT (
    public.has_role(auth.uid(), 'admin'::public.app_role)
    OR EXISTS (SELECT 1 FROM public.navigation_permissions np
      WHERE np.user_id = auth.uid() AND np.nav_section = 'cs_team_performance' AND np.allowed IS TRUE)
  ) THEN
    RAISE EXCEPTION 'CS Team Performance is not enabled for this user' USING ERRCODE = '42501';
  END IF;
  IF p_start IS NULL OR p_end IS NULL OR p_end < p_start THEN
    RAISE EXCEPTION 'Invalid date range' USING ERRCODE = '22023';
  END IF;
  RETURN QUERY
  WITH creators AS (
    SELECT r.user_id AS id, CASE WHEN bool_or(r.role = 'cs_admin'::public.app_role) THEN 'cs_admin' ELSE 'customer_service' END AS kind
    FROM public.user_roles r
    WHERE r.role IN ('customer_service'::public.app_role, 'cs_admin'::public.app_role)
    GROUP BY r.user_id
  )
  SELECT c.id, p.full_name, c.kind,
    count(*)::bigint,
    count(*) FILTER (WHERE l.status NOT IN ('needs_quote', 'waiting_complete_details'))::bigint,
    count(*) FILTER (WHERE l.status IN ('scheduled', 'tech_conversate_cx', 'job_in_progress', 'job_done', 'paid', 'partial_paid'))::bigint,
    count(*) FILTER (WHERE l.status IN ('job_done', 'paid', 'partial_paid'))::bigint,
    count(*) FILTER (WHERE l.status = 'cancelled')::bigint
  FROM public.leads l
  JOIN creators c ON c.id = l.created_by
  LEFT JOIN public.profiles p ON p.id = c.id
  WHERE l.created_at >= p_start AND l.created_at <= p_end
  GROUP BY c.id, p.full_name, c.kind;
END;
$$;

CREATE OR REPLACE FUNCTION public.cs_team_performance_trend(p_start timestamptz, p_end timestamptz, p_timezone text)
RETURNS TABLE(month date, member_id uuid, member_name text, member_role text, total_added bigint, engaged bigint, scheduled bigint, completed bigint, cancelled bigint)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
#variable_conflict use_column
BEGIN
  IF auth.uid() IS NULL OR NOT (
    public.has_role(auth.uid(), 'admin'::public.app_role)
    OR EXISTS (SELECT 1 FROM public.navigation_permissions np
      WHERE np.user_id = auth.uid() AND np.nav_section = 'cs_team_performance' AND np.allowed IS TRUE)
  ) THEN
    RAISE EXCEPTION 'CS Team Performance is not enabled for this user' USING ERRCODE = '42501';
  END IF;
  IF p_start IS NULL OR p_end IS NULL OR p_timezone IS NULL OR p_end < p_start OR p_end - p_start > interval '400 days' THEN
    RAISE EXCEPTION 'Invalid date range' USING ERRCODE = '22023';
  END IF;
  RETURN QUERY
  WITH creators AS (
    SELECT r.user_id AS id, CASE WHEN bool_or(r.role = 'cs_admin'::public.app_role) THEN 'cs_admin' ELSE 'customer_service' END AS kind
    FROM public.user_roles r
    WHERE r.role IN ('customer_service'::public.app_role, 'cs_admin'::public.app_role)
    GROUP BY r.user_id
  ), monthly AS (
    SELECT date_trunc('month', l.created_at AT TIME ZONE p_timezone)::date AS month_start, c.id, c.kind, l.status
    FROM public.leads l
    JOIN creators c ON c.id = l.created_by
    WHERE l.created_at >= p_start AND l.created_at <= p_end
  )
  SELECT m.month_start, m.id, p.full_name, m.kind,
    count(*)::bigint,
    count(*) FILTER (WHERE m.status NOT IN ('needs_quote', 'waiting_complete_details'))::bigint,
    count(*) FILTER (WHERE m.status IN ('scheduled', 'tech_conversate_cx', 'job_in_progress', 'job_done', 'paid', 'partial_paid'))::bigint,
    count(*) FILTER (WHERE m.status IN ('job_done', 'paid', 'partial_paid'))::bigint,
    count(*) FILTER (WHERE m.status = 'cancelled')::bigint
  FROM monthly m
  LEFT JOIN public.profiles p ON p.id = m.id
  GROUP BY m.month_start, m.id, p.full_name, m.kind;
END;
$$;
COMMIT;

-- Rollback (Scheduled then leaves out Tech Conversate Cx again): re-run the
-- DROP/CREATE/REVOKE/GRANT block of 20261231001400_cs_team_performance_cancelled.sql and
-- the whole of 20261231004000_cs_team_performance_trend.sql.
