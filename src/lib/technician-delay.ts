/**
 * Technician Delay Alert: a customer wrote that they are still waiting, and the technician on
 * the job was texted. Rules, sending and permissions are in the database (migration
 * 20261231004500) and the `technician-delay-alert` Edge Function; this only shows them.
 */
import type { AppRole } from "@/types";

export const DELAY_STATUSES = ["queued", "sending", "sent", "delivered", "failed", "unknown", "office", "trial"] as const;
export type DelayStatus = (typeof DELAY_STATUSES)[number];
export type DelayReason = "late" | "no_show" | "no_contact" | "manual";

export interface DelayAlert {
  id: string;
  lead_id: string;
  complaint_at: string | null;
  updated_at: string;
  /** null for CS Admin, who sees only that the alert is on. */
  status: DelayStatus | null;
  reason: DelayReason | null;
  note: string | null;
  quote: string | null;
  complaint_count: number;
  tech_name: string | null;
  sent_at: string | null;
  delivered_at: string | null;
  tech_replied_at: string | null;
  created_at: string | null;
}

export const DELAY_STATUS_LABEL: Record<DelayStatus, string> = {
  queued: "Sending", sending: "Sending", sent: "Sent", delivered: "Delivered",
  failed: "Not delivered", unknown: "Check chat", office: "Office to act", trial: "Trial, not sent",
};
export const DELAY_REASON_LABEL: Record<DelayReason, string> = {
  late: "Customer is still waiting", no_show: "Technician did not come", no_contact: "Nobody contacted the customer", manual: "Turned on by hand",
};
/** The statuses a delay alert can apply to; the database enforces the same list. */
export const DELAY_LEAD_STATUSES: readonly string[] = ["scheduled", "tech_conversate_cx", "job_in_progress"];

export const canSeeDelayAlert = (role: AppRole | null | undefined) => role === "admin" || role === "processor" || role === "cs_admin";
export const canManageDelayAlert = (role: AppRole | null | undefined) => role === "admin" || role === "processor";

const text = (value: unknown) => (typeof value === "string" ? value : null);

export function parseDelayAlert(row: unknown): DelayAlert | null {
  if (!row || typeof row !== "object") return null;
  const v = row as Record<string, unknown>;
  if (typeof v.id !== "string" || typeof v.lead_id !== "string") return null;
  const known = <T extends string>(value: unknown, list: readonly T[]) => ((list as readonly unknown[]).includes(value) ? (value as T) : null);
  return {
    id: v.id, lead_id: v.lead_id, complaint_at: text(v.complaint_at), updated_at: text(v.updated_at) ?? "",
    status: known(v.status, DELAY_STATUSES), reason: known(v.reason, Object.keys(DELAY_REASON_LABEL) as DelayReason[]),
    note: text(v.note), quote: text(v.quote), complaint_count: typeof v.complaint_count === "number" ? v.complaint_count : 1,
    tech_name: text(v.tech_name), sent_at: text(v.sent_at), delivered_at: text(v.delivered_at),
    tech_replied_at: text(v.tech_replied_at), created_at: text(v.created_at),
  };
}

/** Seconds from the customer's text to Quo accepting ours, or null. */
export function secondsToSend(alert: Pick<DelayAlert, "complaint_at" | "sent_at">): number | null {
  if (!alert.complaint_at || !alert.sent_at) return null;
  const seconds = Math.round((Date.parse(alert.sent_at) - Date.parse(alert.complaint_at)) / 1000);
  return Number.isFinite(seconds) && seconds >= 0 ? seconds : null;
}

export type DelayMode = "off" | "trial" | "on";
export interface DelayCheckRow { id: string; job_id: string | null; decision: string; action: string; quote: string | null; created_at: string }
export interface DelaySettings { mode: DelayMode; texts_24h: number; daily_limit: number; checks: DelayCheckRow[] }

export const DELAY_ACTION_LABEL: Record<string, string> = {
  no_delay: "Not a delay", send: "Technician texted", trial_send: "Would text the technician", repeat: "Repeat, not texted again",
  office: "Office told", trial_office: "Would tell the office", no_evidence: "No clear words", job_changed: "Job changed",
  switched_off: "Switched off", too_slow: "AI did not answer in time",
};
