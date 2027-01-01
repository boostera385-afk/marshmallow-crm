/**
 * Customer Mood: how the customer feels, read by AI from their Quo texts or set by hand.
 * Advisory only. Stored in `lead_customer_moods` (migration 20261231004200); who sees it is the
 * Feature Access section "customer_mood", enforced by marshmallow_private.can_see_customer_mood.
 */
import type { AppRole } from "@/types";

export const MOODS = ["calm", "angry", "hurry", "casual", "confused"] as const;
export type Mood = (typeof MOODS)[number];

export interface CustomerMood {
  lead_id: string;
  /** null: AI read the chat and found no clear mood, or is about to read it. */
  mood: Mood | null;
  source: "ai" | "manual";
  quote: string | null;
  message_at: string | null;
  /** Who set it by hand. */
  set_by: string | null;
  updated_at: string;
}

export const MOOD_INFO: Record<Mood, { label: string; meaning: string; chip: string }> = {
  calm: { label: "Calm", meaning: "Friendly, normal conversation", chip: "border-emerald-500/40 bg-emerald-500/10 text-emerald-700 hover:bg-emerald-500/15 dark:text-emerald-300" },
  angry: { label: "Angry", meaning: "Dissatisfied or frustrated", chip: "border-red-500/45 bg-red-500/10 text-red-700 hover:bg-red-500/15 dark:text-red-300" },
  hurry: { label: "In a hurry", meaning: "Needs a quick reply or visit", chip: "border-amber-500/50 bg-amber-500/10 text-amber-800 hover:bg-amber-500/15 dark:text-amber-300" },
  casual: { label: "Casual", meaning: "Relaxed, informal chat", chip: "border-sky-500/40 bg-sky-500/10 text-sky-700 hover:bg-sky-500/15 dark:text-sky-300" },
  confused: { label: "Confused", meaning: "Worried or needs something explained", chip: "border-violet-500/40 bg-violet-500/10 text-violet-700 hover:bg-violet-500/15 dark:text-violet-300" },
};

/** Roles that may set a mood by hand; set_customer_mood enforces the same rule. */
export function canSetCustomerMood(role: AppRole | null | undefined): boolean {
  return role === "admin" || role === "cs_admin";
}

const text = (value: unknown) => (typeof value === "string" ? value : null);

/** A table or realtime row, or null when it is not a usable mood. */
export function parseCustomerMood(row: unknown): CustomerMood | null {
  if (!row || typeof row !== "object") return null;
  const value = row as Record<string, unknown>;
  const mood = value.mood ?? null;
  if (typeof value.lead_id !== "string" || typeof value.updated_at !== "string") return null;
  if (mood !== null && !(MOODS as readonly unknown[]).includes(mood)) return null;
  if (value.source !== "ai" && value.source !== "manual") return null;
  return { lead_id: value.lead_id, mood: mood as Mood | null, source: value.source, quote: text(value.quote), message_at: text(value.message_at), set_by: text(value.set_by), updated_at: value.updated_at };
}

const STALE_MS = 7 * 24 * 60 * 60 * 1000;

/** When the mood was true: the customer's text for AI, the moment it was set for a person. */
export const moodTime = (mood: CustomerMood) => (mood.source === "ai" ? mood.message_at ?? mood.updated_at : mood.updated_at);

/** After 7 days a mood says how the customer was, not how they are. */
export const isMoodStale = (mood: CustomerMood, now = Date.now()) => now - Date.parse(moodTime(mood)) > STALE_MS;
