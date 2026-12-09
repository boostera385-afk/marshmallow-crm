import { supabase } from "@/integrations/supabase/client";

const BUCKET = "lead-photos";

export const PHOTO_DELETE_BLOCKED_MESSAGE =
  "You can't remove this photo. Only an Admin, a CS Admin, a Processor or the person who uploaded it can.";

/**
 * Deletes saved lead photos: the `lead_photos` row first, then the stored file.
 *
 * RLS reports a denied delete as "0 rows", not as an error, so the deleted rows
 * are read back. A file is only removed once its row is confirmed gone, otherwise
 * the lead keeps a record that points at nothing (a blank tile).
 *
 * Throws when the rows could not be deleted or checked. `blocked` lists photos
 * that still exist because the caller may not delete them. A photo someone else
 * already removed counts as removed.
 */
export async function deleteLeadPhotos(leadId: string, paths: string[]): Promise<{ removed: string[]; blocked: string[] }> {
  if (paths.length === 0) return { removed: [], blocked: [] };

  const { data: deletedRows, error } = await supabase
    .from("lead_photos")
    .delete()
    .eq("lead_id", leadId)
    .in("photo_url", paths)
    .select("photo_url");
  if (error) throw error;

  const deleted = new Set((deletedRows ?? []).map((row) => row.photo_url));
  const unconfirmed = paths.filter((path) => !deleted.has(path));

  // The rows are already gone: a leftover file is invisible to users, so a
  // storage failure must not be reported as a failed removal.
  if (deleted.size > 0) {
    const { error: storageError } = await supabase.storage.from(BUCKET).remove([...deleted]);
    if (storageError) console.warn("Photo record removed, but its file was not:", storageError.message);
  }

  if (unconfirmed.length === 0) return { removed: paths, blocked: [] };

  const { data: remaining, error: remainingError } = await supabase
    .from("lead_photos")
    .select("photo_url")
    .eq("lead_id", leadId)
    .in("photo_url", unconfirmed);
  if (remainingError) throw remainingError;

  const stillThere = new Set((remaining ?? []).map((row) => row.photo_url));
  return {
    removed: paths.filter((path) => !stillThere.has(path)),
    blocked: paths.filter((path) => stillThere.has(path)),
  };
}

/** False when the stored file cannot be signed (e.g. it no longer exists). */
export async function canSignLeadPhoto(path: string): Promise<boolean> {
  const { data, error } = await supabase.storage.from(BUCKET).createSignedUrl(path, 60);
  return !error && Boolean(data?.signedUrl);
}
