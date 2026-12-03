-- =============================================================================
-- Migration : 20261231001100_lead_photos_processor_delete.sql
-- Purpose   : Let a Processor delete lead_photos rows, matching the storage rule.
--
-- DEFECT
--   storage.objects (bucket lead-photos) lets Admin, Processor or the uploader
--   delete a file, but public.lead_photos only let Admin or the uploader delete
--   the row. A Processor removing a CS photo deleted the file and kept the row,
--   leaving a blank tile on the lead (80 rows on 44 leads, 2026-12-03).
--
-- NOT CHANGED : CS, CS Admin and Operator roles still delete only their own
--               uploads. SELECT/INSERT policies and grants are untouched. No
--               data is modified here.
--
-- HARNESS : supabase/tests/203_lead_photos_processor_delete.sql
--           (isolated PGlite: node scripts/test-lead-photos-delete-db.mjs <pglite dir>)
--
-- ROLLBACK
/*
DROP POLICY IF EXISTS "Admin, processor or uploader can delete lead photos" ON public.lead_photos;
CREATE POLICY "Admins can delete lead photos" ON public.lead_photos FOR DELETE TO authenticated
  USING (public.has_role((SELECT auth.uid()), 'admin'::public.app_role)
         OR (uploaded_by IS NOT NULL AND uploaded_by = (SELECT auth.uid())));
*/
-- =============================================================================

DROP POLICY IF EXISTS "Admins can delete lead photos" ON public.lead_photos;
DROP POLICY IF EXISTS "Admin, processor or uploader can delete lead photos" ON public.lead_photos;
CREATE POLICY "Admin, processor or uploader can delete lead photos"
  ON public.lead_photos FOR DELETE TO authenticated
  USING (
    uploaded_by = (SELECT auth.uid())
    OR (SELECT public.has_role((SELECT auth.uid()), 'admin'::public.app_role))
    OR (SELECT public.has_role((SELECT auth.uid()), 'processor'::public.app_role))
  );
