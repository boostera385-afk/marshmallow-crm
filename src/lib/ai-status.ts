/**
 * Statuses the AI Job in Progress check can set, with what it saw (20261231001900;
 * Tech Conversate Cx and "work started" since 20261231002900). Jobs the AI moved to Job in
 * Progress before 2026-12-19 were moved on contact; their hover card quotes the real words.
 */
const AI_TITLES: Record<string, string> = {
  tech_conversate_cx: "Set by AI: the technician and the customer both said they talked",
  job_in_progress: "Set by AI: the work has started (arrived, on site or working)",
  payment_pending: "Set by AI: the technician said the job is completed",
};

/** The AI marker's hover text when the AI check set the lead's current status, else null. */
export function aiStatusTitle(lead: { status?: string | null; status_source?: string | null }): string | null {
  return lead.status_source === "ai" && lead.status ? AI_TITLES[lead.status] ?? null : null;
}

/** Short "why" for each status the AI can set, shown to every role. */
export const AI_STATUS_REASONS: Record<string, string> = {
  tech_conversate_cx: "The technician and the customer both said they talked.",
  job_in_progress: "The technician or the customer said the work has started.",
  payment_pending: "The technician said the job is completed.",
};

export interface AiMoveQuote { speaker: "Customer" | "Technician"; text: string }

/**
 * The words the AI relied on, from its own log line
 * ('AI moved X to Y. Customer said: "...". Technician said: "...". ...').
 * Unknown wording returns no quotes; the caller then shows the line as written.
 */
export function aiMoveQuotes(message: string | null | undefined): AiMoveQuote[] {
  if (!message) return [];
  const quotes: AiMoveQuote[] = [];
  const pattern = /\b(Customer|Technician) said: "([\s\S]*?)"(?=\.(?:\s|$))/g;
  for (const match of message.matchAll(pattern)) {
    const text = match[2].trim();
    if (text) quotes.push({ speaker: match[1] as AiMoveQuote["speaker"], text });
  }
  return quotes;
}
