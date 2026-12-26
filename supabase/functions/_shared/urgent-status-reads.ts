// =============================================================================
// Bounded reads for refresh-urgent-statuses.
//
// The job used to read every saved AI status (the API returns at most 1,000 rows)
// and put every non-urgent lead id into one URL. From ~1,000 ids that URL was
// refused with HTTP 400 on every run, and the error was ignored, so cancelled
// leads kept old labels such as "Schedule Confirmed" (102 on 2026-12-26).
// Urgent leads beyond row 1,000 also looked unchecked and were sent to AI again.
//
// Every failed read is reported to the caller, never treated as "no rows".
// =============================================================================

/** Values per `in.(...)` filter, keeping request URLs short. */
export const READ_CHUNK = 100;
export const CANCEL_LABEL = "Need to Cancel";
export const CANCELLED_STATUSES = ["cancelled", "cancellation_requested"];

type Result = PromiseLike<{ data: unknown; error: { message: string } | null }>;

/** Runs one read per chunk and joins the rows. Throws on the first failed chunk. */
export async function readInChunks<T>(values: readonly string[], read: (chunk: string[]) => Result): Promise<T[]> {
  const unique = [...new Set(values.filter(Boolean))];
  const rows: T[] = [];
  for (let i = 0; i < unique.length; i += READ_CHUNK) {
    const { data, error } = await read(unique.slice(i, i + READ_CHUNK));
    if (error) throw new Error(error.message);
    rows.push(...((data ?? []) as T[]));
  }
  return rows;
}

export interface StaleCancelledLead { id: string; status: string | null; customer_phone: string | null }

/**
 * Cancelled leads whose AI label does not say so yet, taken from the embedded
 * lead of each saved status. Already corrected leads are left out, so they are
 * not rewritten on every run.
 */
export function staleCancelledLeads(rows: unknown): StaleCancelledLead[] {
  if (!Array.isArray(rows)) return [];
  return rows.flatMap((row: { status?: string; leads?: StaleCancelledLead | StaleCancelledLead[] | null }) => {
    const lead = Array.isArray(row?.leads) ? row.leads[0] : row?.leads;
    return lead && row.status !== CANCEL_LABEL && CANCELLED_STATUSES.includes(lead.status ?? "") ? [lead] : [];
  });
}
