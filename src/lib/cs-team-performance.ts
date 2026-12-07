import { z } from "zod";
import { supabase } from "@/integrations/supabase/client";

export type CsMemberRow = { id: string; name: string; role: "CS" | "CS Admin"; totalAdded: number; engaged: number; scheduled: number; completed: number;
  /** null when the database function predates the cancelled count (shown as "—", never guessed). */
  cancelled: number | null; conversionRate: string };

const count = z.union([z.number(), z.string()]).transform(Number).pipe(z.number().int().nonnegative());
const rowSchema = z.object({ member_id: z.string(), member_name: z.string().nullable(), member_role: z.enum(["customer_service", "cs_admin"]), total_added: count, engaged: count, scheduled: count, completed: count, cancelled: count.optional() });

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
 * added). Set from the team's real range (~5–25%) so the colours separate people;
 * below minLeads leads a rate is too noisy to judge and stays neutral.
 */
export const CONVERSION_TARGETS = { good: 12, fair: 6, minLeads: 20 } as const;

export type ConversionBand = "good" | "fair" | "low" | "insufficient";

export function conversionBand(row: Pick<CsMemberRow, "totalAdded" | "completed">): ConversionBand {
  if (row.totalAdded < CONVERSION_TARGETS.minLeads) return "insufficient";
  const rate = (row.completed / row.totalAdded) * 100;
  if (rate >= CONVERSION_TARGETS.good) return "good";
  if (rate >= CONVERSION_TARGETS.fair) return "fair";
  return "low";
}

/** "98 of 354 leads cancelled (27.7%)", or null when the cancelled count is unavailable. */
export function cancelRateText(row: Pick<CsMemberRow, "totalAdded" | "cancelled">): string | null {
  if (row.cancelled === null) return null;
  const pct = row.totalAdded > 0 ? ((row.cancelled / row.totalAdded) * 100).toFixed(1) : "0.0";
  return `${row.cancelled} of ${row.totalAdded} leads cancelled (${pct}%)`;
}
