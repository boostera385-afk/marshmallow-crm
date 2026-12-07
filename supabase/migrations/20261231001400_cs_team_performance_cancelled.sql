-- Purpose: CS Team Performance shows how many of each member's leads were
-- cancelled, next to Jobs Completed. Adds a `cancelled` column to
-- public.cs_team_performance: leads created in the range by the member whose
-- current status is 'cancelled' (a pending cancellation_requested is not counted).
-- A RETURNS TABLE change cannot be made with CREATE OR REPLACE, so the function is
-- dropped and recreated in one transaction. The caller check (Admin or an allowed
-- 'cs_team_performance' navigation_permissions row), aggregate-only output,
-- SECURITY DEFINER with empty search_path and grants are unchanged from
-- 20261128000000_cs_team_performance_access.sql. Same scan and indexes; one more
-- FILTER aggregate. No table, RLS, policy or data change. Idempotent.
BEGIN;
DROP FUNCTION IF EXISTS public.cs_team_performance(timestamptz, timestamptz);
CREATE FUNCTION public.cs_team_performance(p_start timestamptz, p_end timestamptz)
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
    count(*) FILTER (WHERE l.status IN ('scheduled', 'job_in_progress', 'job_done', 'paid', 'partial_paid'))::bigint,
    count(*) FILTER (WHERE l.status IN ('job_done', 'paid', 'partial_paid'))::bigint,
    count(*) FILTER (WHERE l.status = 'cancelled')::bigint
  FROM public.leads l
  JOIN creators c ON c.id = l.created_by
  LEFT JOIN public.profiles p ON p.id = c.id
  WHERE l.created_at >= p_start AND l.created_at <= p_end
  GROUP BY c.id, p.full_name, c.kind;
END;
$$;
REVOKE ALL ON FUNCTION public.cs_team_performance(timestamptz, timestamptz) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.cs_team_performance(timestamptz, timestamptz) TO authenticated;
COMMIT;

-- Rollback: re-run the CREATE in 20261128000000_cs_team_performance_access.sql after
--   DROP FUNCTION IF EXISTS public.cs_team_performance(timestamptz, timestamptz);
-- (the 7-column version). The frontend then shows "—" in the Cancelled column for
-- Admin/granted users.
