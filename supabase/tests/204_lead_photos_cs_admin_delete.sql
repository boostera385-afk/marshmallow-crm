-- WRITE-BASED HARNESS. ISOLATED POSTGRES ONLY (scripts/test-lead-photos-delete-db.mjs).
-- Covers 20261231002400_lead_photos_cs_admin_delete (after 001100): who can delete a photo row,
-- and that the row and storage rules agree. Synthetic rows only; rolls back.
BEGIN;
CREATE TEMP TABLE checks(name text, result text);
GRANT ALL ON checks TO authenticated, anon;
-- Rows deleted as a given user, or -1 when refused with an error.
CREATE FUNCTION pg_temp.deleted_as(p_user text, p_role text, stmt text) RETURNS integer LANGUAGE plpgsql AS $$
DECLARE n integer;
BEGIN
  PERFORM set_config('request.jwt.claim.sub', p_user, true);
  EXECUTE format('SET LOCAL ROLE %I', p_role);
  BEGIN
    EXECUTE stmt; GET DIAGNOSTICS n = ROW_COUNT;
  EXCEPTION WHEN insufficient_privilege THEN n := -1;
  END;
  RESET ROLE;
  RETURN n;
END $$;

-- 1 admin, 2 processor, 3 CS (uploader), 4 CS Admin, 5 OPR, 6 OPR Admin, 7 no role, 8 other CS.
INSERT INTO auth.users SELECT ('20300000-0000-4000-8000-00000000000' || n)::uuid FROM generate_series(1, 8) n;
INSERT INTO public.user_roles VALUES
  ('20300000-0000-4000-8000-000000000001', 'admin'), ('20300000-0000-4000-8000-000000000002', 'processor'),
  ('20300000-0000-4000-8000-000000000003', 'customer_service'), ('20300000-0000-4000-8000-000000000004', 'cs_admin'),
  ('20300000-0000-4000-8000-000000000005', 'opr'), ('20300000-0000-4000-8000-000000000006', 'opr_admin'),
  ('20300000-0000-4000-8000-000000000008', 'customer_service');
-- One CS-uploaded photo (row + file) per user, plus one without an uploader.
INSERT INTO public.lead_photos(photo_url, uploaded_by)
SELECT 'syn/' || n, '20300000-0000-4000-8000-000000000003' FROM generate_series(1, 8) n;
INSERT INTO public.lead_photos(photo_url, uploaded_by) VALUES ('syn/no-uploader', NULL);
INSERT INTO storage.objects(bucket_id, name, owner_id)
SELECT 'lead-photos', 'syn/' || n, '20300000-0000-4000-8000-000000000003' FROM generate_series(1, 8) n;

CREATE TEMP TABLE outcome AS
SELECT n, label, expected,
  pg_temp.deleted_as('20300000-0000-4000-8000-00000000000' || n, 'authenticated',
    format('DELETE FROM public.lead_photos WHERE photo_url = %L', 'syn/' || n)) AS row_deleted,
  pg_temp.deleted_as('20300000-0000-4000-8000-00000000000' || n, 'authenticated',
    format('DELETE FROM storage.objects WHERE name = %L', 'syn/' || n)) AS file_deleted
FROM (VALUES (1, 'Admin', 1), (2, 'Processor', 1), (3, 'CS uploader', 1), (4, 'CS Admin', 1), (5, 'OPR', 0),
             (6, 'OPR Admin', 0), (7, 'No role', 0), (8, 'Other CS', 0)) v(n, label, expected);
INSERT INTO checks SELECT label || ': photo row delete = ' || expected, CASE WHEN row_deleted = expected THEN 'PASS' ELSE 'FAIL' END FROM outcome;
INSERT INTO checks SELECT label || ': row and file rules agree', CASE WHEN row_deleted = file_deleted THEN 'PASS' ELSE 'FAIL' END FROM outcome;
INSERT INTO checks SELECT 'CS cannot delete a photo without an uploader', CASE WHEN pg_temp.deleted_as(
  '20300000-0000-4000-8000-000000000003', 'authenticated', $$DELETE FROM public.lead_photos WHERE photo_url = 'syn/no-uploader'$$) = 0 THEN 'PASS' ELSE 'FAIL' END;
INSERT INTO checks SELECT 'anon cannot delete photo rows', CASE WHEN pg_temp.deleted_as(
  '', 'anon', 'DELETE FROM public.lead_photos') = -1 THEN 'PASS' ELSE 'FAIL' END;

SELECT name, result FROM checks;
ROLLBACK;
