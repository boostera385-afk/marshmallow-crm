-- =============================================================================
-- Migration : 20261231002400_lead_photos_cs_admin_delete.sql
-- Purpose   : Let CS Admin remove lead photos, like Admin and Processor.
--
-- WHY (manager request, 2026-12-09)
--   The CS Admin account could not remove photos others uploaded: both delete
--   rules (photo row and stored file) allowed only Admin, Processor or the
--   uploader, so the CRM showed "Only an Admin, a Processor or the person who
--   uploaded it can." Decision: give CS Admin the same photo-removal permission.
--
-- WHAT
--   Recreates the two DELETE policies with cs_admin added, keeping the row rule
--   (public.lead_photos) and the file rule (storage.objects, bucket lead-photos)
--   identical so a removal never leaves a row without its file or the reverse.
--
-- NOT CHANGED : CS, OPR and OPR Admin still remove only their own uploads; anon
--               cannot delete; SELECT/INSERT/UPDATE policies, grants and data.
--               Idempotent (DROP POLICY IF EXISTS + CREATE).
--
-- HARNESS : supabase/tests/204_lead_photos_cs_admin_delete.sql
--           (isolated PGlite: node scripts/test-lead-photos-delete-db.mjs <pglite dir>)
--
-- ROLLBACK : re-run 20261231001100_lead_photos_processor_delete.sql (row rule)
--            and section 4 of 20261231000100_security_audit_least_privilege.sql
--            (file rule), after dropping the two policies created here.
-- =============================================================================

BEGIN;

DROP POLICY IF EXISTS "Admin, processor or uploader can delete lead photos" ON public.lead_photos;
DROP POLICY IF EXISTS "Admin, CS Admin, processor or uploader can delete lead photos" ON public.lead_photos;
CREATE POLICY "Admin, CS Admin, processor or uploader can delete lead photos"
  ON public.lead_photos FOR DELETE TO authenticated
  USING (
    uploaded_by = (SELECT auth.uid())
    OR (SELECT public.has_role((SELECT auth.uid()), 'admin'::public.app_role))
    OR (SELECT public.has_role((SELECT auth.uid()), 'cs_admin'::public.app_role))
    OR (SELECT public.has_role((SELECT auth.uid()), 'processor'::public.app_role))
  );

DROP POLICY IF EXISTS "Admin, processor or uploader can delete lead-photos" ON storage.objects;
DROP POLICY IF EXISTS "Admin, CS Admin, processor or uploader can delete lead-photos" ON storage.objects;
CREATE POLICY "Admin, CS Admin, processor or uploader can delete lead-photos"
  ON storage.objects FOR DELETE TO authenticated
  USING (
    bucket_id = 'lead-photos'
    AND (
      owner_id = (SELECT auth.uid())::text
      OR (SELECT public.has_role((SELECT auth.uid()), 'admin'::public.app_role))
      OR (SELECT public.has_role((SELECT auth.uid()), 'cs_admin'::public.app_role))
      OR (SELECT public.has_role((SELECT auth.uid()), 'processor'::public.app_role))
    )
  );

COMMIT;
