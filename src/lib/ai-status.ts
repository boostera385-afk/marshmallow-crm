/** Statuses the AI Job in Progress check can set, with what it saw (20261231001900). */
const AI_TITLES: Record<string, string> = {
  job_in_progress: "Set by AI: the customer confirmed the technician contacted them",
  payment_pending: "Set by AI: the technician said the job is completed",
};

/** The AI marker's hover text when the AI check set the lead's current status, else null. */
export function aiStatusTitle(lead: { status?: string | null; status_source?: string | null }): string | null {
  return lead.status_source === "ai" && lead.status ? AI_TITLES[lead.status] ?? null : null;
}
