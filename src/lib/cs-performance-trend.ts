import { endOfDay, format, startOfMonth, subMonths } from "date-fns";
import { z } from "zod";
import { supabase } from "@/integrations/supabase/client";
import { CONVERSION_TARGETS } from "@/lib/cs-team-performance";

/** Monthly CS performance for the Analytics "Performance Graph" tab. */
export type TrendCounts = { totalAdded: number; engaged: number; scheduled: number; completed: number; cancelled: number };
export type CsTrendRow = TrendCounts & { /** "yyyy-MM" */ month: string; id: string; name: string; role: "CS" | "CS Admin" };
export type TrendMetric = "conversion" | keyof TrendCounts;
export type TrendMember = { id: string; name: string; role: CsTrendRow["role"]; byMonth: Record<string, TrendCounts>; period: TrendCounts };

export const TREND_MAX_MONTHS = 12;
/** One colour per line; more lines than this cannot be told apart. */
export const MAX_SERIES = 8;

export const TREND_METRICS: { key: TrendMetric; label: string }[] = [
  { key: "conversion", label: "Conversion rate" },
  { key: "totalAdded", label: "Leads added" },
  { key: "engaged", label: "Engaged" },
  { key: "scheduled", label: "Scheduled" },
  { key: "completed", label: "Jobs completed" },
  { key: "cancelled", label: "Cancelled" },
];

const empty = (): TrendCounts => ({ totalAdded: 0, engaged: 0, scheduled: 0, completed: 0, cancelled: 0 });
function add(target: TrendCounts, source: TrendCounts) {
  target.totalAdded += source.totalAdded;
  target.engaged += source.engaged;
  target.scheduled += source.scheduled;
  target.completed += source.completed;
  target.cancelled += source.cancelled;
}

const count = z.union([z.number(), z.string()]).transform(Number).pipe(z.number().int().nonnegative());
const rowSchema = z.object({
  month: z.string().regex(/^\d{4}-\d{2}-\d{2}/), member_id: z.string(), member_name: z.string().nullable(),
  member_role: z.enum(["customer_service", "cs_admin"]), total_added: count, engaged: count, scheduled: count, completed: count, cancelled: count,
});

/** The last 12 calendar months, the current one included, in the viewer's time zone. */
export function trendRange(now: Date) {
  return { startMs: startOfMonth(subMonths(now, TREND_MAX_MONTHS - 1)).getTime(), endMs: endOfDay(now).getTime() };
}

/** Month keys, oldest first, ending with the current month. */
export function trendMonths(now: Date, months: number): string[] {
  const current = startOfMonth(now);
  return Array.from({ length: months }, (_, i) => format(subMonths(current, months - 1 - i), "yyyy-MM"));
}

/** Team-wide monthly counts; the database allows the same users as cs_team_performance. */
export async function fetchCsPerformanceTrend(startMs: number, endMs: number): Promise<CsTrendRow[]> {
  const { data, error } = await supabase.rpc("cs_team_performance_trend", {
    p_start: new Date(startMs).toISOString(), p_end: new Date(endMs).toISOString(),
    p_timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC",
  });
  if (error) throw new Error(error.code === "42501" ? "CS Team Performance is not enabled for your account. Ask an Admin." : "The Performance Graph could not be loaded. Retry in a moment.");
  const parsed = z.array(rowSchema).safeParse(data ?? []);
  if (!parsed.success) throw new Error("The Performance Graph returned unexpected data. Retry in a moment.");
  return parsed.data.map((row) => ({
    month: row.month.slice(0, 7), id: row.member_id, name: row.member_name || "Unknown CS Agent", role: row.member_role === "cs_admin" ? "CS Admin" : "CS",
    totalAdded: row.total_added, engaged: row.engaged, scheduled: row.scheduled, completed: row.completed, cancelled: row.cancelled,
  }));
}

/**
 * The same rows from leads the caller can already read, for Analytics users without
 * the team-wide grant. Status groups match that fallback's CS Team Performance table.
 */
export function trendRowsFromLeads(
  leads: { created_at: string; status: string; created_by: string | null }[],
  roles: Map<string, string>,
  names: Map<string, string | null>,
): CsTrendRow[] {
  const rows = new Map<string, CsTrendRow>();
  for (const lead of leads) {
    const role = lead.created_by ? roles.get(lead.created_by) : undefined;
    if (!lead.created_by || (role !== "customer_service" && role !== "cs_admin")) continue;
    const month = format(new Date(lead.created_at), "yyyy-MM");
    const key = `${lead.created_by}|${month}`;
    const row = rows.get(key) ?? { month, id: lead.created_by, name: names.get(lead.created_by) || "Unknown CS Agent", role: role === "cs_admin" ? "CS Admin" as const : "CS" as const, ...empty() };
    row.totalAdded += 1;
    if (!["needs_quote", "waiting_complete_details"].includes(lead.status)) row.engaged += 1;
    if (["scheduled", "tech_conversate_cx", "job_in_progress", "job_done", "paid", "partial_paid"].includes(lead.status)) row.scheduled += 1;
    if (["job_done", "paid", "partial_paid"].includes(lead.status)) row.completed += 1;
    if (lead.status === "cancelled") row.cancelled += 1;
    rows.set(key, row);
  }
  return [...rows.values()];
}

/** Members with leads in the given months, most leads first (then by id, so the order is stable). */
export function trendMembers(rows: CsTrendRow[], months: string[]): TrendMember[] {
  const wanted = new Set(months);
  const members = new Map<string, TrendMember>();
  for (const row of rows) {
    if (!wanted.has(row.month) || row.totalAdded === 0) continue;
    const member = members.get(row.id) ?? { id: row.id, name: row.name, role: row.role, byMonth: {}, period: empty() };
    add((member.byMonth[row.month] ??= empty()), row);
    add(member.period, row);
    members.set(row.id, member);
  }
  return [...members.values()].sort((a, b) => b.period.totalAdded - a.period.totalAdded || a.id.localeCompare(b.id));
}

/** null means "no leads", which is a gap in the graph and never 0%. */
export function trendValue(counts: TrendCounts | undefined, metric: TrendMetric): number | null {
  if (!counts || counts.totalAdded === 0) return null;
  return metric === "conversion" ? (counts.completed / counts.totalAdded) * 100 : counts[metric];
}

/** Only a rate can be too noisy to judge; a count is exact at any size. */
export function isLowSample(counts: TrendCounts | undefined, metric: TrendMetric): boolean {
  return metric === "conversion" && !!counts && counts.totalAdded > 0 && counts.totalAdded < CONVERSION_TARGETS.minLeads;
}

/** Rate: the whole team's jobs / leads. Counts: the mean per member who added leads. */
export function teamAverage(counts: (TrendCounts | undefined)[], metric: TrendMetric): number | null {
  const active = counts.filter((c): c is TrendCounts => !!c && c.totalAdded > 0);
  if (active.length === 0) return null;
  const sum = empty();
  active.forEach((c) => add(sum, c));
  return metric === "conversion" ? trendValue(sum, metric) : sum[metric] / active.length;
}

/** Highest first; rates from too few leads go last so one lucky job cannot top the list. */
export function rankMembers(members: TrendMember[], metric: TrendMetric): TrendMember[] {
  return [...members].sort((a, b) =>
    Number(isLowSample(a.period, metric)) - Number(isLowSample(b.period, metric))
    || (trendValue(b.period, metric) ?? 0) - (trendValue(a.period, metric) ?? 0)
    || a.name.localeCompare(b.name));
}

export function formatTrendValue(value: number | null, metric: TrendMetric, average = false): string {
  if (value === null) return "—";
  if (metric === "conversion") return `${value.toFixed(1)}%`;
  return average ? value.toLocaleString("en-US", { maximumFractionDigits: 1 }) : value.toLocaleString("en-US");
}

export type MonthChange = { month: string; previous: string; from: number; to: number; difference: number };

/**
 * Change between the last two finished months. The current month is left out: it is
 * still filling up, so comparing it with a full month would always look like a drop.
 */
export function lastFullMonthChange(member: TrendMember, months: string[], metric: TrendMetric): MonthChange | "too_few" | null {
  const [previous, month] = months.slice(-3, -1);
  if (!previous || !month) return null;
  const from = trendValue(member.byMonth[previous], metric);
  const to = trendValue(member.byMonth[month], metric);
  if (from === null || to === null) return null;
  if (isLowSample(member.byMonth[previous], metric) || isLowSample(member.byMonth[month], metric)) return "too_few";
  // Rounded as displayed, so a tiny difference reads "No change" and not "Up 0.0".
  return { month, previous, from, to, difference: Math.round((to - from) * 10) / 10 };
}

/** Which lines are on, and each person's colour slot. A colour stays with its person. */
export type SeriesState = { on: string[]; slots: Record<string, number> };

export function initialSeries(ids: string[]): SeriesState {
  const on = ids.slice(0, MAX_SERIES);
  return { on, slots: Object.fromEntries(on.map((id, i) => [id, i])) };
}

export function toggleSeries(state: SeriesState, id: string): SeriesState {
  if (state.on.includes(id)) return { ...state, on: state.on.filter((x) => x !== id) };
  if (state.on.length >= MAX_SERIES) return state;
  const used = new Set(state.on.map((x) => state.slots[x]));
  let slot = state.slots[id];
  if (slot === undefined || used.has(slot)) slot = Array.from({ length: MAX_SERIES }, (_, i) => i).find((i) => !used.has(i)) ?? 0;
  return { on: [...state.on, id], slots: { ...state.slots, [id]: slot } };
}
