import { z } from "zod";
import { supabase } from "@/integrations/supabase/client";
import { STATUS_LABELS, type LeadStatus } from "@/lib/constants";

export type CsMemberRow = { id: string; name: string; role: "CS" | "CS Admin"; totalAdded: number; engaged: number; scheduled: number; completed: number;
  /** null when the database function predates the cancelled count (shown as "—", never guessed). */
  cancelled: number | null; conversionRate: string };

const count = z.union([z.number(), z.string()]).transform(Number).pipe(z.number().int().nonnegative());
const rowSchema = z.object({ member_id: z.string(), member_name: z.string().nullable(), member_role: z.enum(["customer_service", "cs_admin"]), total_added: count, engaged: count, scheduled: count, completed: count, cancelled: count.optional() });

/**
 * Which current statuses each column counts. The database functions
 * cs_team_performance() and cs_team_performance_trend() use the same lists
 * (migration 20261231004100): change both together.
 */
export const CS_STATUS_GROUPS = {
  notEngaged: ["needs_quote", "waiting_complete_details"],
  scheduled: ["scheduled", "tech_conversate_cx", "job_in_progress", "job_done", "partial_paid", "paid"],
  completed: ["job_done", "partial_paid", "paid"],
  cancelled: ["cancelled"],
} as const satisfies Record<string, readonly LeadStatus[]>;

/** What one lead adds to its creator's counts. */
export function csStatusCounts(status: string) {
  const inGroup = (group: keyof typeof CS_STATUS_GROUPS) => Number((CS_STATUS_GROUPS[group] as readonly string[]).includes(status));
  return { engaged: 1 - inGroup("notEngaged"), scheduled: inGroup("scheduled"), completed: inGroup("completed"), cancelled: inGroup("cancelled") };
}

/** Shared by the team-wide report and the caller-scoped fallback: same columns, same order. */
export function toCsMemberRow(member: { id: string; name: string | null; role: "customer_service" | "cs_admin"; total: number; engaged: number; scheduled: number; completed: number; cancelled: number | null }): CsMemberRow {
  return { id: member.id, name: member.name || "Unknown CS Agent", role: member.role === "cs_admin" ? "CS Admin" : "CS", totalAdded: member.total, engaged: member.engaged,
    scheduled: member.scheduled, completed: member.completed, cancelled: member.cancelled, conversionRate: member.total > 0 ? ((member.completed / member.total) * 100).toFixed(1) : "0.0" };
}

/**
 * Team-wide CS Team Performance counts (aggregates only, no lead rows). The
 * database allows Admin and users granted "CS Team Performance" in Feature Access.
 */
export async function fetchCsTeamPerformance(startMs: number, endMs: number): Promise<CsMemberRow[]> {
  const { data, error } = await supabase.rpc("cs_team_performance", { p_start: new Date(startMs).toISOString(), p_end: new Date(endMs).toISOString() });
  if (error) throw new Error(error.code === "42501" ? "CS Team Performance is not enabled for your account. Ask an Admin." : "CS Team Performance could not be loaded. Retry in a moment.");
  const parsed = z.array(rowSchema).safeParse(data ?? []);
  if (!parsed.success) throw new Error("CS Team Performance returned unexpected data. Retry in a moment.");
  return parsed.data
    .map((row) => toCsMemberRow({ id: row.member_id, name: row.member_name, role: row.member_role, total: row.total_added, engaged: row.engaged, scheduled: row.scheduled, completed: row.completed, cancelled: row.cancelled ?? null }))
    .sort((a, b) => b.totalAdded - a.totalAdded || a.name.localeCompare(b.name));
}

/**
 * Conversion targets for the CS Team Performance report (jobs completed / leads
 * added). Set from the team's real range (~5–25%) so the colours separate people.
 * A member is rated only from minLeads leads in the selected period; below that
 * the rate still shows but stays grey, "Not Yet Evaluated".
 */
export const CONVERSION_TARGETS = { good: 12, fair: 6, minLeads: 250 } as const;

export type ConversionBand = "good" | "fair" | "low" | "insufficient";

export const CONVERSION_BAND_LABEL: Record<ConversionBand, string> = { good: "Good", fair: "Fair", low: "Low", insufficient: "Not Yet Evaluated" };

export function conversionBand(row: Pick<CsMemberRow, "totalAdded" | "completed">): ConversionBand {
  if (row.totalAdded < CONVERSION_TARGETS.minLeads) return "insufficient";
  const rate = (row.completed / row.totalAdded) * 100;
  if (rate >= CONVERSION_TARGETS.good) return "good";
  if (rate >= CONVERSION_TARGETS.fair) return "fair";
  return "low";
}

const statusList = (statuses: readonly LeadStatus[], quote = "") => {
  const names = statuses.map((status) => `${quote}${STATUS_LABELS[status]}${quote}`);
  return names.length > 1 ? `${names.slice(0, -1).join(", ")} or ${names[names.length - 1]}` : names[0];
};

/** How each report column is worked out, shown on its heading. Built from the rules above so it cannot drift from them. */
export const CS_COLUMN_FORMULAS = {
  totalAdded: { label: "Total Added", formula: "Leads this person created in the selected dates" },
  engaged: { label: "Engaged", formula: `Total Added − leads still in ${statusList(CS_STATUS_GROUPS.notEngaged, '"')}` },
  scheduled: { label: "Scheduled", formula: `Leads now in ${statusList(CS_STATUS_GROUPS.scheduled)}` },
  completed: { label: "Jobs Completed", formula: `Leads now in ${statusList(CS_STATUS_GROUPS.completed)}` },
  cancelled: { label: "Cancelled", formula: `Leads now in ${statusList(CS_STATUS_GROUPS.cancelled)}. Pending cancellations are not counted` },
  conversionRate: { label: "Conversion Rate", formula: `Jobs Completed ÷ Total Added × 100. Rated Good, Fair or Low from ${CONVERSION_TARGETS.minLeads} leads` },
} as const;

/** "98 of 354 leads cancelled (27.7%)", or null when the cancelled count is unavailable. */
export function cancelRateText(row: Pick<CsMemberRow, "totalAdded" | "cancelled">): string | null {
  if (row.cancelled === null) return null;
  const pct = row.totalAdded > 0 ? ((row.cancelled / row.totalAdded) * 100).toFixed(1) : "0.0";
  return `${row.cancelled} of ${row.totalAdded} leads cancelled (${pct}%)`;
}
