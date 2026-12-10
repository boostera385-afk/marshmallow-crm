import type { ActiveAlert } from "@/lib/active-alerts";

/**
 * AI Job in Progress alerts (migration 20261231001900), sent only to the AI approvers
 * (20261231002500; default: every Admin):
 *   ai_job_suggestion  - only the technician confirmed contact; a person checks and
 *                        moves the job to Job in Progress;
 *   ai_payment_pending - the technician said the job is completed; AI moved it to
 *                        Payment Pending.
 *   ai_payment_suggestion - Trial (20261231002300): the technician said the job is
 *                        completed; a person checks and moves it to Payment Pending.
 * The server closes them itself when the lead moves on.
 */
export const AI_JOB_ALERT_KINDS = ["ai_job_suggestion", "ai_payment_suggestion", "ai_payment_pending"] as const;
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
  /** The lead's status now; a suggestion can only be accepted while it is Scheduled. */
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

export type AiMoveTarget = "job_in_progress" | "payment_pending";

/**
 * Where a person can move the lead from this alert, or null: a Job in Progress
 * suggestion while the lead is Scheduled; a Payment Pending approval while it is
 * Scheduled or Job in Progress. The server checks it again.
 */
export function suggestionTarget(item: Pick<AiJobAlertItem, "kind" | "leadId" | "leadStatus">): AiMoveTarget | null {
  if (!item.leadId) return null;
  if (item.kind === "ai_job_suggestion" && item.leadStatus === "scheduled") return "job_in_progress";
  if (item.kind === "ai_payment_suggestion" && (item.leadStatus === "scheduled" || item.leadStatus === "job_in_progress")) return "payment_pending";
  return null;
}
export const canMoveSuggestion = (item: Pick<AiJobAlertItem, "kind" | "leadId" | "leadStatus">) => suggestionTarget(item) !== null;
