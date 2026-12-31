-- Purpose: monthly counts per Customer Service / CS Admin member for the Analytics
-- "Performance Graph" tab, in one call instead of one cs_team_performance() call per
-- month. Same caller check (Admin or an allowed 'cs_team_performance'
-- navigation_permissions row), same members and same status groups as
-- public.cs_team_performance, so a month here equals the report for those dates.
-- Aggregates only (no lead rows); SECURITY DEFINER with an empty search_path.
-- Months follow p_timezone, the viewer's time zone, like the report's date range.
-- The range is capped at 400 days (the tab asks for 12 months).
-- New function only: no table, RLS, policy, index or data change. Idempotent.
BEGIN;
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
    count(*) FILTER (WHERE m.status IN ('scheduled', 'job_in_progress', 'job_done', 'paid', 'partial_paid'))::bigint,
    count(*) FILTER (WHERE m.status IN ('job_done', 'paid', 'partial_paid'))::bigint,
    count(*) FILTER (WHERE m.status = 'cancelled')::bigint
  FROM monthly m
  LEFT JOIN public.profiles p ON p.id = m.id
  GROUP BY m.month_start, m.id, p.full_name, m.kind;
END;
$$;
REVOKE ALL ON FUNCTION public.cs_team_performance_trend(timestamptz, timestamptz, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.cs_team_performance_trend(timestamptz, timestamptz, text) TO authenticated;
COMMIT;

-- Rollback (the Performance Graph tab then shows its "could not be loaded" message):
--   DROP FUNCTION IF EXISTS public.cs_team_performance_trend(timestamptz, timestamptz, text);
