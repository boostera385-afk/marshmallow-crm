import { supabase } from "@/integrations/supabase/client";
import { isOperatorRole } from "@/lib/access";
import { canAssignLeadTag } from "@/lib/lead-tags";
import { NEW_SCHEDULE_TAG } from "@/lib/schedule-requirement";
import type { AppRole } from "@/types";

/** Hover notes of a lead's current "Customer Require New Schedule" tag (lead_new_schedule_notes). */
export interface NewScheduleNote {
  source: "person" | "ai";
  set_by_name: string | null;
  set_at: string;
  /** The schedule requirement that was already saved when the tag was set. */
  requirement_at_set: string | null;
  note: string | null;
  note_by_name: string | null;
  note_at: string | null;
  customer_quote: string | null;
  customer_quote_at: string | null;
  /** The day/time the AI read from the customer's words. Advisory; never saved as the schedule. */
  requested_schedule: string | null;
}

export const NEW_SCHEDULE_NOTE_MAX = 500;
const COLUMNS = "source, set_by_name, set_at, requirement_at_set, note, note_by_name, note_at, customer_quote, customer_quote_at, requested_schedule";
// Not in the generated types until migration 20261231003500 is applied and they are regenerated.
const notesTable = () => supabase.from("lead_new_schedule_notes" as never);

export const canReadNewScheduleNote = (role: AppRole | null | undefined) => Boolean(role) && !isOperatorRole(role);
/** The roles that can set the tag can add its date, time and note. */
export const canEditNewScheduleNote = (role: AppRole | null | undefined) => canAssignLeadTag(role, NEW_SCHEDULE_TAG);

/** Null when the tag was set before these notes were recorded. */
export async function fetchNewScheduleNote(leadId: string): Promise<NewScheduleNote | null> {
  const { data, error } = await notesTable().select(COLUMNS).eq("lead_id", leadId).maybeSingle();
  if (error) throw new Error(error.message);
  return (data as unknown as NewScheduleNote | null) ?? null;
}

/** Saves the note; the database stamps who wrote it and when. */
export async function saveNewScheduleNote(leadId: string, note: string): Promise<void> {
  const { data, error } = await notesTable().update({ note: note.trim() || null } as never).eq("lead_id", leadId).select("lead_id");
  if (error || !(data as unknown[] | null)?.length) {
    throw new Error("The schedule was saved, but the note was not. Try again, or refresh to check the lead still has the tag.");
  }
}

/**
 * The schedule the customer now wants, from the lead's saved requirement. "earlier" means
 * it is unchanged since before the tag, so it may still be the old schedule.
 */
export function newScheduleWanted(requirement: string | null | undefined, note: NewScheduleNote | null | undefined): { value: string | null; earlier: boolean } {
  const value = requirement?.trim() || null;
  return { value, earlier: Boolean(value && note && value === note.requirement_at_set?.trim()) };
}

/** The dates to show, one per entry (the picker saves one per line), without repeats. */
export function scheduleLines(value: string | null | undefined): string[] {
  return [...new Set((value ?? "").split("\n").map((line) => line.trim()).filter(Boolean))];
}

/** The agreed appointment, e.g. "Sat, Jan 2, 2027 · 9:00 AM – 11:00 AM"; null without a date. */
export function agreedScheduleText(lead: { scheduled_date?: string | null; scheduled_time_start?: string | null; scheduled_time_end?: string | null }): string | null {
  const [year, month, day] = (lead.scheduled_date ?? "").slice(0, 10).split("-").map(Number);
  if (!year || !month || !day) return null;
  // Built from parts: parsing "YYYY-MM-DD" as UTC shows the day before in the Americas.
  const date = new Date(year, month - 1, day).toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", year: "numeric" });
  const clock = (value: string | null | undefined) => {
    const [hour, minute] = (value ?? "").split(":").map(Number);
    return value && Number.isInteger(hour) && Number.isInteger(minute)
      ? new Date(2000, 0, 1, hour, minute).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", hour12: true }) : null;
  };
  const times = [clock(lead.scheduled_time_start), clock(lead.scheduled_time_end)].filter(Boolean).join(" – ");
  return times ? `${date} · ${times}` : date;
}
