import type { ActiveAlert } from "@/lib/active-alerts";

/**
 * AI Job in Progress alerts, sent only to the AI approvers (the chosen Admins, or
 * every Admin, and every Processor since 20261231002900):
 *   ai_conversate_suggestion - contact confirmed by one side (or both, not automatic);
 *                        a person checks and moves the job to Tech Conversate Cx;
 *   ai_tech_conversate - both sides said they talked; AI moved it to Tech Conversate Cx;
 *   ai_job_suggestion  - the work has started (arrived / on site / working); a person
 *                        checks and moves the job to Job in Progress;
 *   ai_payment_suggestion - the technician said the job is completed; a person checks
 *                        and moves it to Payment Pending;
 *   ai_payment_pending - the technician said the job is completed; AI moved it to
 *                        Payment Pending;
 *   ai_job_delayed     - an emergency or delay (rain, a death, illness, car trouble);
 *                        nothing moved, a person checks and reschedules if needed.
 * The server closes them itself when the lead moves on.
 */
export const AI_JOB_ALERT_KINDS = ["ai_job_suggestion", "ai_payment_suggestion", "ai_payment_pending",
  "ai_conversate_suggestion", "ai_tech_conversate", "ai_job_delayed"] as const;
export type AiJobAlertKind = typeof AI_JOB_ALERT_KINDS[number];

export interface AiJobAlertLead {
  id: string;
  job_id: string | null;
  customer_name: string | null;
  status: string;
  tech_name: string | null;
  service_type: string | null;
}

export interface AiJobAlertItem {
  key: string;
  kind: AiJobAlertKind;
  notificationIds: string[];
  leadId: string | null;
  message: string;
  createdAt: string;
  jobId: string | null;
  customerName: string;
  techName: string | null;
  serviceType: string | null;
  /** The lead's status now; a suggestion can only be accepted from the statuses it applies to. */
  leadStatus: string | null;
}

export const isAiJobAlertKind = (kind: string | null | undefined): kind is AiJobAlertKind =>
  (AI_JOB_ALERT_KINDS as readonly string[]).includes(kind ?? "");

/** One card per (kind, lead), newest first; alerts dismissed in this tab are left out. */
export function buildAiJobAlertItems(alerts: ActiveAlert[], leads: AiJobAlertLead[], dismissed: ReadonlySet<string> = new Set()): AiJobAlertItem[] {
  const byLead = new Map(leads.map((lead) => [lead.id, lead]));
  const items = new Map<string, AiJobAlertItem>();
  const ordered = [...alerts].sort((a, b) => b.created_at.localeCompare(a.created_at));
  for (const alert of ordered) {
    if (dismissed.has(alert.id) || !isAiJobAlertKind(alert.kind)) continue;
    const key = `${alert.kind}:${alert.lead_id ?? alert.id}`;
    const existing = items.get(key);
    if (existing) { existing.notificationIds.push(alert.id); continue; }
    const lead = alert.lead_id ? byLead.get(alert.lead_id) : undefined;
    items.set(key, {
      key, kind: alert.kind, notificationIds: [alert.id], leadId: alert.lead_id, message: alert.message, createdAt: alert.created_at,
      jobId: lead?.job_id ?? null, customerName: lead?.customer_name || "Lead", techName: lead?.tech_name ?? null,
      serviceType: lead?.service_type ?? null, leadStatus: lead?.status ?? null,
    });
  }
  return [...items.values()];
}

export type AiMoveTarget = "tech_conversate_cx" | "job_in_progress" | "payment_pending";

/**
 * Where a person can move the lead from this alert, or null: a Tech Conversate Cx
 * approval while the lead is Scheduled; a Job in Progress approval while it is
 * Scheduled or Tech Conversate Cx; a Payment Pending approval while it is Scheduled,
 * Tech Conversate Cx or Job in Progress. Information alerts (AI moved it, job
 * delayed) move nothing. The server checks it again.
 */
export function suggestionTarget(item: Pick<AiJobAlertItem, "kind" | "leadId" | "leadStatus">): AiMoveTarget | null {
  if (!item.leadId) return null;
  const status = item.leadStatus ?? "";
  if (item.kind === "ai_conversate_suggestion" && status === "scheduled") return "tech_conversate_cx";
  if (item.kind === "ai_job_suggestion" && ["scheduled", "tech_conversate_cx"].includes(status)) return "job_in_progress";
  if (item.kind === "ai_payment_suggestion" && ["scheduled", "tech_conversate_cx", "job_in_progress"].includes(status)) return "payment_pending";
  return null;
}
/** Alerts that ask a person to approve a move (the others only inform). */
export const isApprovalAlert = (kind: AiJobAlertKind) =>
  kind === "ai_conversate_suggestion" || kind === "ai_job_suggestion" || kind === "ai_payment_suggestion";
export const canMoveSuggestion = (item: Pick<AiJobAlertItem, "kind" | "leadId" | "leadStatus">) => suggestionTarget(item) !== null;
