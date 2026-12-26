import { supabase } from "@/integrations/supabase/client";
import { canSeeTechDetails } from "@/lib/access";
import { formatTechnicianSchedule } from "@/lib/message-templates";
import { isLocationOnlyOperator } from "@/lib/operator-privacy";
import type { Json } from "@/integrations/supabase/types";
import type { AppRole, Lead } from "@/types";

/**
 * "Customer #": the job's number in one technician's chat. Each technician has
 * their own count, so the number only means something with the technician's phone.
 * Server rules: supabase/migrations/20261231003300_customer_series_number.sql.
 */
export type TechMessageSchedule = {
  date: string | null;
  start: string | null;
  end: string | null;
  at: string;
  by_name: string | null;
};

/** The stored JSON as a schedule, or null when it is missing or not in the expected shape. */
export function readCopiedSchedule(value: Json | null | undefined): TechMessageSchedule | null {
  if (!value || typeof value !== "object" || Array.isArray(value) || typeof value.at !== "string") return null;
  const text = (key: string) => (typeof value[key] === "string" ? (value[key] as string) : null);
  return { date: text("date"), start: text("start"), end: text("end"), at: value.at, by_name: text("by_name") };
}

export interface TechSeriesSuggestion {
  /** saved: already on this lead. chat: already sent to this technician. next: next in the series. */
  source: "saved" | "chat" | "next" | "none";
  number: number | null;
  used: { number: number; job_id: string | null }[];
}

export interface SavedTechSeries {
  tech_series_number: number;
  tech_message_schedule: TechMessageSchedule;
  duplicate_job_ids: string[];
}

type Schedule = Pick<Lead, "scheduled_date" | "scheduled_time_start" | "scheduled_time_end">;
type SeriesLead = Schedule & Pick<Lead, "id" | "tech_number">;

/** Mirrors the role check in save_tech_series(); the server decides. */
export const canSaveTechSeries = (role: AppRole | null | undefined) => role === "admin" || role === "processor";

/** Same people who see the technician's name and phone. */
export const canSeeTechSeries = (role: AppRole | null | undefined) =>
  Boolean(role) && canSeeTechDetails(role) && !isLocationOnlyOperator(role);

export const techPhoneKey = (phone: string | null | undefined) => {
  const digits = (phone ?? "").replace(/\D/g, "");
  return digits.length >= 10 ? digits.slice(-10) : null;
};

/** 1-9999 from "5", "#5" or " # 5 "; null for anything else. */
export function parseSeriesNumber(value: string): number | null {
  const match = value.trim().match(/^#?\s*(\d{1,4})$/);
  const number = match ? Number(match[1]) : 0;
  return number > 0 ? number : null;
}

const clock = (time: string | null | undefined) => time?.slice(0, 5) || null;
const sameSchedule = (a: Schedule, b: Schedule) =>
  (a.scheduled_date || null) === (b.scheduled_date || null)
  && clock(a.scheduled_time_start) === clock(b.scheduled_time_start)
  && clock(a.scheduled_time_end) === clock(b.scheduled_time_end);

/** The form shows a schedule or technician phone that is not on the saved lead yet. */
export const hasUnsavedMessageDetails = (current: SeriesLead, saved: SeriesLead) =>
  !sameSchedule(current, saved)
  || (current.tech_number ?? "").replace(/\D/g, "").slice(-10) !== (saved.tech_number ?? "").replace(/\D/g, "").slice(-10);

const copiedSchedule = (copied: Pick<TechMessageSchedule, "date" | "start" | "end">): Schedule =>
  ({ scheduled_date: copied.date, scheduled_time_start: copied.start, scheduled_time_end: copied.end } as Schedule);

/** "MONDAY 9th November between 9:00am-11:00am", never "Today": it is read on later days. */
export const formatCopiedSchedule = (copied: Pick<TechMessageSchedule, "date" | "start" | "end">) =>
  formatTechnicianSchedule(copiedSchedule(copied), new Date(0));

// Once the visit is over, a changed schedule no longer needs a new message.
const VISIT_OVER = new Set(["job_done", "payment_pending", "payment_requested", "partial_paid", "paid", "cancelled"]);

/** The technician was given a different schedule from the one now on the lead. */
export function scheduleChangedSinceCopy(lead: Schedule & Pick<Lead, "status" | "tech_message_schedule">): boolean {
  const copied = readCopiedSchedule(lead.tech_message_schedule);
  return copied !== null && !VISIT_OVER.has(lead.status) && !sameSchedule(lead, copiedSchedule(copied));
}

/** "#5" or "#5 John"; null when the text is an ordinary search. */
export function parseSeriesSearch(query: string): { number: number; tech: string } | null {
  const match = query.match(/^#\s?(\d{1,4})(?:\s+(.+))?$/);
  return match ? { number: Number(match[1]), tech: (match[2] ?? "").trim().toLowerCase() } : null;
}

export const matchesSeriesSearch = (
  lead: Pick<Lead, "tech_series_number" | "tech_name">,
  search: { number: number; tech: string },
) => lead.tech_series_number === search.number && (!search.tech || (lead.tech_name ?? "").toLowerCase().includes(search.tech));

/** Activity-log wording, or null when the action is not about the Customer #. */
export function techSeriesActivityText(action: string, details: Record<string, unknown> | null | undefined): string | null {
  const number = details?.series_number;
  if (action === "tech_series_cleared") return `changed the technician and cleared Customer #${number}`;
  if (action !== "tech_series_saved") return null;
  const previous = details?.previous_number;
  // The audit row stores only date, start and end.
  const schedule = details?.schedule as Pick<TechMessageSchedule, "date" | "start" | "end"> | undefined;
  return `saved Customer #${number}${previous && previous !== number ? ` (was #${previous})` : ""}${schedule?.date ? ` for ${formatCopiedSchedule(schedule)}` : ""}`;
}

export async function fetchTechSeriesSuggestion(leadId: string): Promise<TechSeriesSuggestion> {
  const { data, error } = await supabase.rpc("suggest_tech_series", { p_lead_id: leadId });
  if (error) throw new Error(error.message);
  return data as unknown as TechSeriesSuggestion;
}

/** Saves the number with the schedule that was just copied. The server refuses a stale schedule or technician. */
export async function saveTechSeries(lead: SeriesLead, number: number): Promise<SavedTechSeries> {
  const { data, error } = await supabase.rpc("save_tech_series", {
    p_lead_id: lead.id,
    p_number: number,
    p_tech_number: lead.tech_number,
    p_date: lead.scheduled_date || null,
    p_start: lead.scheduled_time_start || null,
    p_end: lead.scheduled_time_end || null,
  });
  if (error) throw new Error(error.message);
  return data as unknown as SavedTechSeries;
}
