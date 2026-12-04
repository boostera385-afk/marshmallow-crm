/**
 * Optional lead columns added by migrations that may not be applied yet.
 *
 * The lead list selects explicit columns, and PostgREST rejects a select that
 * names a column the database does not have (Postgres 42703). Asking for an
 * optional column through this helper keeps the list working before the
 * migration is applied: the first missing-column error drops that column for the
 * rest of the session, and the others are still requested.
 */
export const LEAD_AI_TAG_COLUMN = "cs_tag_source";
/** 'ai' when the AI Job in Progress check set the current status (20261231001200). */
export const LEAD_AI_STATUS_COLUMN = "status_source";
const OPTIONAL_COLUMNS = [LEAD_AI_TAG_COLUMN, LEAD_AI_STATUS_COLUMN];

type QueryError = { code?: string; message: string } | null;
type QueryResult<T> = { data: T | null; error: QueryError };

const missingColumns = new Set<string>();

export function isMissingColumnError(error: QueryError, column: string): boolean {
  return Boolean(error && error.code === "42703" && error.message.includes(column));
}

export async function selectWithAiTagColumn<T>(
  baseColumns: string,
  run: (columns: string) => PromiseLike<QueryResult<T>>,
): Promise<QueryResult<T>> {
  for (;;) {
    const optional = OPTIONAL_COLUMNS.filter((column) => !missingColumns.has(column));
    const result = await run(optional.length ? `${baseColumns}, ${optional.join(", ")}` : baseColumns);
    const missing = optional.find((column) => isMissingColumnError(result.error, column));
    if (!missing) return result;
    missingColumns.add(missing);
  }
}

/** Test hook: forget previous missing-column results. */
export function resetOptionalLeadColumns() {
  missingColumns.clear();
}
