/**
 * Keeping the cards on the Leads page current.
 *
 * The page holds two copies of a visible lead: the light list row, which delta
 * reads and realtime keep current, and the full card row, read once when the
 * lead comes on screen. These helpers stop an older card row from hiding a
 * newer list row. `updated_at` is set by the database (leads_set_updated_at),
 * so comparing it never depends on a browser's clock.
 */
type StampedLead = { id: string; updated_at?: string | null };

/** Wait this long before re-reading changed cards, so a burst of changes costs one request. */
export const CARD_REFRESH_DELAY_MS = 300;
/** Retry a failed re-read after this long; the newer list values stay on screen meanwhile. */
export const CARD_REFRESH_RETRY_MS = 30_000;

const isNewer = (a: StampedLead, b: StampedLead) => Date.parse(a.updated_at ?? "") > Date.parse(b.updated_at ?? "");

/** The row to show: the full card row, with the list's values on top while the list is newer. */
export function currentCardRow<T extends StampedLead>(listRow: T, cardRow: T | undefined): T {
  if (!cardRow) return listRow;
  return isNewer(listRow, cardRow) ? { ...cardRow, ...listRow } : cardRow;
}

/** Visible leads that changed after their card row was read, as a stable "id@updated_at" key. */
export function staleCardKey<T extends StampedLead>(visible: readonly T[], cardRows: Readonly<Record<string, T>>): string {
  return visible
    .filter((lead) => cardRows[lead.id] && isNewer(lead, cardRows[lead.id]))
    .map((lead) => `${lead.id}@${lead.updated_at}`)
    .join(",");
}

export const staleCardIds = (key: string): string[] => (key ? key.split(",").map((part) => part.slice(0, part.indexOf("@"))) : []);

/** Adds re-read rows for cards still on screen; an answer that arrives late never replaces a newer row. */
export function mergeCardRows<T extends StampedLead>(cardRows: Record<string, T>, fresh: readonly T[]): Record<string, T> {
  const next = { ...cardRows };
  let changed = false;
  for (const row of fresh) {
    if (!next[row.id] || isNewer(next[row.id], row)) continue;
    next[row.id] = row;
    changed = true;
  }
  return changed ? next : cardRows;
}
