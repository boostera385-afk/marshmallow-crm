import type { AppRole, CsTag } from "@/types";

/** Tags that drive the scheduling flow — the only ones Operators are meant to see. */
export const SCHEDULE_TAGS: CsTag[] = [
  "ready_to_schedule",
  "confirmation_sent",
  "waiting_schedule_confirmation",
  "booked",
];

const TAGS_BY_ROLE: Record<AppRole, CsTag[]> = {
  admin: [...SCHEDULE_TAGS, "incomplete_details"],
  customer_service: [...SCHEDULE_TAGS],
  processor: ["ready_to_schedule", "waiting_schedule_confirmation", "incomplete_details"],
  opr: [],
  cs_admin: [...SCHEDULE_TAGS],
  opr_admin: [],
};

/**
 * Quotation Master is a per-user flag rather than a role; Admins count as one implicitly.
 * CS Admins do not — they are on the receiving end of quote work, not the queue that does it.
 */
export function isQuotationMaster(
  role: AppRole | null | undefined,
  isQuotationMasterFlag?: boolean | null,
): boolean {
  return role === "admin" || isQuotationMasterFlag === true;
}

interface AssignableTagOptions {
  /** `profiles.is_quotation_master` for the current user. */
  isQuotationMaster?: boolean | null;
}

export function getAssignableLeadTags(
  role: AppRole | null | undefined,
  options: AssignableTagOptions = {},
): CsTag[] {
  if (!role) return [];

  // Operators never assign tags, whatever else is flagged on their profile.
  if (role === "opr") return [];

  const tags = [...(TAGS_BY_ROLE[role] ?? [])];

  // Quotation Masters flag incomplete leads back to the CS who created them.
  if (isQuotationMaster(role, options.isQuotationMaster) && !tags.includes("incomplete_details")) {
    tags.push("incomplete_details");
  }

  return tags;
}

export function canAssignLeadTag(
  role: AppRole | null | undefined,
  tag: CsTag,
  options: AssignableTagOptions = {},
): boolean {
  return getAssignableLeadTags(role, options).includes(tag);
}

export function isScheduleTag(tag: string | null | undefined): boolean {
  return Boolean(tag) && SCHEDULE_TAGS.includes(tag as CsTag);
}

/**
 * Tags the schedule confirmation AI can set: Ready to schedule (customer accepted
 * our time) and Customer Require New Schedule (customer asked for another time).
 */
export const AI_SETTABLE_TAGS: CsTag[] = ["ready_to_schedule", "confirmation_sent"];

/**
 * Whether the lead's current tag was set by the schedule confirmation AI. Any
 * later tag change by a person clears the marker in the database.
 */
export function isAiSetTag(lead: { cs_tag?: string | null; cs_tag_source?: string | null }): boolean {
  return AI_SETTABLE_TAGS.includes(lead.cs_tag as CsTag) && lead.cs_tag_source === "ai";
}

const TAG_PILL_CLASSES: Record<CsTag, string> = {
  booked: "bg-emerald-100 text-emerald-800 dark:bg-emerald-400/20 dark:text-emerald-200",
  ready_to_schedule: "bg-indigo-100 text-indigo-800 dark:bg-indigo-400/20 dark:text-indigo-200",
  incomplete_details: "bg-rose-100 text-rose-800 dark:bg-rose-400/20 dark:text-rose-200",
  // Solid orange in both themes (2026-12-12): the earlier soft tint (orange-400/20)
  // read as brown on the dark card and was easy to confuse with "Waiting for CX" (amber).
  confirmation_sent: "bg-orange-500 text-orange-950 dark:bg-orange-500 dark:text-orange-950",
  waiting_schedule_confirmation: "bg-amber-100 text-amber-800 dark:bg-amber-400/20 dark:text-amber-200",
};

/** Colours of the lead card's tag pill; amber for a tag this build does not know. */
export function csTagPillClass(tag: string | null | undefined): string {
  return TAG_PILL_CLASSES[tag as CsTag] ?? TAG_PILL_CLASSES.waiting_schedule_confirmation;
}
