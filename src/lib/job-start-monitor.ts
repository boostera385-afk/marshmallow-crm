import { z } from "zod";
import { supabase } from "@/integrations/supabase/client";
import type { Json } from "@/integrations/supabase/types";

// AI Job in Progress (migrations 20261231001200, 20261231001300, 20261231001900 and 20261231002500).
const nullableText = z.string().nullable().optional();
const result = z.object({
  decision: z.enum(["confirmed", "suggested", "completed", "not_yet", "blocked", "needs_review", "unavailable"]),
  score: z.number(), applied: z.boolean(), reason: z.string().nullable().optional(),
  tech_quote: nullableText, customer_quote: nullableText, completed_quote: nullableText, block_quote: nullableText,
  moved_to: z.enum(["job_in_progress", "payment_pending"]).nullable().optional(),
  block_side: z.enum(["technician", "customer"]).nullable().optional(),
  accepted_by: nullableText, accepted_at: nullableText, mode: z.enum(["off", "trial", "on"]).optional(),
});
const row = z.object({
  lead_id: z.string().uuid(), job_id: z.string(), status: z.string(), status_source: z.string().nullable(),
  customer_name: z.string().nullable(), service_type: z.string().nullable(), tech_name: z.string().nullable(),
  scheduled_date: z.string().nullable(), scheduled_time_start: z.string().nullable(),
  eligible: z.boolean(), state: z.string(), generation: z.number().int(), checked_at: z.string().nullable(), result: result.nullable(),
});
const person = z.object({ id: z.string().uuid(), name: z.string() });
const schema = z.object({
  mode: z.enum(["off", "trial", "on"]), changed_at: z.string(), cooldown_until: z.string().nullable(),
  daily_checks: z.number(), daily_limit: z.number(), ingestion_paused: z.boolean(), can_configure: z.boolean(),
  total: z.number(), rows: z.array(row),
  // AI approvers (20261231002500). Before that migration the server let every Admin
  // and Processor accept, so a missing can_approve keeps that behaviour.
  can_approve: z.boolean().optional().default(true),
  approvers: z.array(person).optional().default([]),
  approvers_default: z.boolean().optional().default(true),
  approver_options: z.array(person.extend({ role: z.enum(["admin", "processor"]), selected: z.boolean() })).nullable().optional().default(null),
});
export type JobStartRow = z.infer<typeof row>;
export type JobStartMode = z.infer<typeof schema>["mode"];
export type JobStartStatus = z.infer<typeof schema>;

async function call(input: { [key: string]: Json | undefined }): Promise<unknown> {
  const { data, error } = await supabase.rpc("job_start_monitor", { p_input: input });
  if (error) {
    // Server messages are written for the office team; keep them.
    if (error.code === "42883" || error.code === "PGRST202") throw new Error("AI Job in Progress is not installed yet. Ask Admin to apply the migration.");
    throw new Error(error.message || "AI Job in Progress is unavailable. Retry.");
  }
  return data;
}

const saved = z.object({ saved: z.literal(true) });
export const fetchJobStartMonitor = async (offset: number) => schema.parse(await call({ action: "status", offset }));
export const configureJobStartMonitor = async (input: { mode: JobStartMode; reason: string; expectedChangedAt: string }) =>
  saved.parse(await call({ action: "configure", ...input }));
/** Admin only: who gets the AI alerts and may accept them. Empty = every Admin. */
export const saveJobStartApprovers = async (input: { approverIds: string[]; reason: string }) =>
  saved.parse(await call({ action: "approvers", ...input }));
export const retryJobStartCheck = async (leadId: string) => saved.parse(await call({ action: "retry", leadId }));
/**
 * A person moves a suggested job to Job in Progress. The panel sends the revision it
 * showed; the pop-up does not know it, and the server still requires a current,
 * unapplied suggestion on a Scheduled lead.
 */
export const acceptJobStartSuggestion = async (leadId: string, generation?: number, to?: JobStartTarget) =>
  saved.parse(await call({ action: "accept", leadId, ...(generation === undefined ? {} : { generation }), ...(to ? { to } : {}) }));
export type JobStartTarget = "job_in_progress" | "payment_pending";

// Why the AI set a lead's current status, for the AI tag's hover card
// (20261231002100; Admin and Processor only, same scope as the panel).
const explanation = z.object({
  lead_id: z.string().uuid(), job_id: z.string().nullable(), status: z.string(), status_source: z.string().nullable(),
  move: z.object({
    at: z.string(), by: z.string(), status_from: z.string().nullable(), status_to: z.string().nullable(), message: z.string().nullable(),
  }).nullable(),
  last_check: z.object({ checked_at: z.string(), decision: z.string().nullable(), reason: z.string().nullable() }).nullable(),
});
export type AiStatusExplanation = z.infer<typeof explanation>;
export const fetchAiStatusExplanation = async (leadId: string) => explanation.parse(await call({ action: "explain", leadId }));

/**
 * Where a person can move this job from the AI result, or null: a suggestion or a
 * Trial "customer confirmed" on a Scheduled job -> Job in Progress; a Trial
 * "technician said completed" on a Scheduled or Job in Progress job -> Payment
 * Pending (20261231002300). Only results that are not applied or accepted yet.
 */
export function jobStartAcceptTarget(job: Pick<JobStartRow, "result" | "status" | "eligible">): JobStartTarget | null {
  const r = job.result;
  if (!r || r.applied || r.accepted_by || !job.eligible) return null;
  if ((r.decision === "suggested" || r.decision === "confirmed") && job.status === "scheduled") return "job_in_progress";
  if (r.decision === "completed" && (job.status === "scheduled" || job.status === "job_in_progress")) return "payment_pending";
  return null;
}
export const canAcceptJobStart = (job: Pick<JobStartRow, "result" | "status" | "eligible">) => jobStartAcceptTarget(job) !== null;

/** One plain sentence for the office team. */
export function jobStartSummary(job: Pick<JobStartRow, "result" | "status" | "status_source">): string {
  const r = job.result;
  if (!r) return "Not checked yet.";
  if (r.decision === "completed") {
    if (r.applied) return "Technician said the job is completed. AI moved it to Payment Pending.";
    if (r.accepted_by) return `Accepted by ${r.accepted_by}. Payment Pending.`;
    return "Technician said the job is completed. Trial: not moved — check it and move it to Payment Pending if right.";
  }
  if (r.decision === "confirmed") {
    // The customer's confirmation decides (2026-12-07); the technician's is extra.
    const who = r.tech_quote ? "Technician and customer both confirmed." : "Customer confirmed.";
    if (r.applied) return `${who} AI moved the job to Job in Progress.`;
    if (r.accepted_by) return `Accepted by ${r.accepted_by}. Job in Progress.`;
    return `${who} Trial: not moved — check and move it if right.`;
  }
  if (r.decision === "suggested") {
    if (r.accepted_by) return `Accepted by ${r.accepted_by}. Job in Progress.`;
    return r.tech_quote ? "Only the technician confirmed (60%). Check and move it if right." : "Only the customer confirmed (60%). Check and move it if right.";
  }
  if (r.decision === "blocked") return r.block_side === "technician" ? "Technician reported a problem. Nothing was changed." : "Customer reported a problem. Nothing was changed.";
  if (r.decision === "needs_review") return "AI could not back up what it found. Check the chats.";
  if (r.decision === "unavailable") return "AI check unavailable. It will retry.";
  if (job.status === "job_in_progress") return "In progress. The technician has not said the job is completed yet.";
  return "Neither the technician nor the customer has confirmed yet.";
}
