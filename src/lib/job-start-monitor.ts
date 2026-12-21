import { z } from "zod";
import { supabase } from "@/integrations/supabase/client";
import type { Json } from "@/integrations/supabase/types";

// AI Job in Progress (migrations 20261231001200, 20261231001300, 20261231001900, 20261231002500, 20261231002800 and
// 20261231002900: Tech Conversate Cx, work started).
const nullableText = z.string().nullable().optional();
const evidence = z.object({ at: z.string(), side: z.enum(["technician", "customer"]), via: z.enum(["text", "call"]) });
const result = z.object({
  // 'confirmed' is the pre-2026-12-19 "customer confirmed" result, still in old rows.
  decision: z.enum(["conversation", "started", "confirmed", "suggested", "completed", "not_yet", "blocked", "needs_review", "unavailable"]),
  score: z.number(), applied: z.boolean(), reason: z.string().nullable().optional(),
  tech_quote: nullableText, customer_quote: nullableText, completed_quote: nullableText, block_quote: nullableText,
  moved_to: z.enum(["tech_conversate_cx", "job_in_progress", "payment_pending"]).nullable().optional(),
  block_side: z.enum(["technician", "customer"]).nullable().optional(),
  // 20261231002900: who said the work started, and what kind of problem stops the job.
  started_quote: nullableText, started_side: z.enum(["technician", "customer"]).nullable().optional(),
  accepted_by: nullableText, accepted_at: nullableText, mode: z.enum(["off", "trial", "on"]).optional(),
  // 20261231002800: the AI's own sentence (kept apart from the counted reason), a
  // completion said after a reported problem, a person's "AI is wrong", and a
  // result whose lead has since left Scheduled / In Progress.
  ai_note: nullableText, after_problem: z.boolean().nullable().optional(),
  rejected_by: nullableText, rejected_at: nullableText, superseded_at: nullableText, superseded_by_status: nullableText,
  review_token: z.string().uuid().nullable().optional(),
  audit_verdict: z.enum(["right", "wrong", "missed"]).nullable().optional(),
  evidence: z.record(z.string(), evidence).optional(),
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
  // Which moves are automatic in mode On (20261231002800); before it, both were.
  auto_tech_conversate: z.boolean().optional().default(true),
  auto_job_in_progress: z.boolean().optional().default(true),
  auto_payment_pending: z.boolean().optional().default(true),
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
export const configureJobStartMonitor = async (input: {
  mode: JobStartMode; reason: string; expectedChangedAt: string; autoTechConversate?: boolean; autoJobInProgress?: boolean; autoPaymentPending?: boolean;
}) => saved.parse(await call({ action: "configure", ...input }));
/** Admin only: which Admins get the AI alerts and may accept them (empty = every Admin). Every Processor always does. */
export const saveJobStartApprovers = async (input: { approverIds: string[]; reason: string }) =>
  saved.parse(await call({ action: "approvers", ...input }));
export const retryJobStartCheck = async (leadId: string) => saved.parse(await call({ action: "retry", leadId }));
/**
 * An AI approver moves a job as the AI result suggests (Tech Conversate Cx, Job in
 * Progress or Payment Pending). Both entry points send the check they displayed.
 */
export const acceptJobStartSuggestion = async (leadId: string, generation?: number, to?: JobStartTarget, reviewToken?: string) =>
  saved.parse(await call({ action: "accept", leadId, ...(generation === undefined ? {} : { generation }), ...(to ? { to } : {}), ...(reviewToken ? { reviewToken } : {}) }));
export type JobStartTarget = "tech_conversate_cx" | "job_in_progress" | "payment_pending";
export const JOB_START_TARGET_LABELS: Record<JobStartTarget, string> = {
  tech_conversate_cx: "Tech Conversate Cx", job_in_progress: "Job in Progress", payment_pending: "Payment Pending",
};
/**
 * An AI approver marks the current AI result wrong (20261231002800). Changes no
 * lead; the scorecard counts it as a wrong result.
 */
export const rejectJobStartResult = async (leadId: string, input: { generation?: number; note?: string; reviewToken?: string } = {}) =>
  saved.parse(await call({ action: "reject", leadId, ...(input.generation === undefined ? {} : { generation: input.generation }),
    ...(input.reviewToken ? { reviewToken: input.reviewToken } : {}),
    ...(input.note?.trim() ? { note: input.note.trim() } : {}) }));

export type JobStartAuditVerdict = "right" | "wrong" | "missed";
export const auditJobStartResult = async (input: {
  leadId: string; reviewToken: string; verdict: JobStartAuditVerdict; auditTarget: JobStartTarget; note: string;
}) => saved.parse(await call({ action: "audit", ...input, note: input.note.trim() }));

// How right the AI was (Admin, read-only, 20261231002800).
const count = z.number().int();
const scorecard = z.object({
  days: count, checks: count, unavailable: count, shared_quotes: count,
  by_decision: z.array(z.object({ decision: z.string(), total: count, right_n: count, wrong: count, missed: count, open: count })),
  gates: z.array(z.object({
    rule: z.enum(["payment_pending", "job_in_progress", "tech_conversate_cx"]), judged: count, right_n: count, wrong: count,
    missed: count.optional(), recall: z.number().nullable().optional(), ready: z.boolean(), needs: z.string(),
  })),
  independent: z.array(z.object({
    rule: z.enum(["payment_pending", "job_in_progress", "tech_conversate_cx"]), right_n: count, wrong: count, missed: count,
  })).optional(),
  review: z.array(z.object({
    lead_id: z.string().uuid(), job_id: z.string().nullable(), decision: z.string(), verdict: z.enum(["wrong", "missed"]),
    status_at_check: z.string(), outcome_status: z.string().nullable(), checked_at: z.string(),
    reviewed_by_name: z.string().nullable(), review_note: z.string().nullable(), quote: z.string().nullable(),
  })),
});
export type JobStartScorecard = z.infer<typeof scorecard>;
export const fetchJobStartScorecard = async (days = 14) => scorecard.parse(await call({ action: "scorecard", days }));

/** An AI approver may mark this result wrong: a suggestion, confirmation, completion or problem not reviewed yet. */
export function canRejectJobStart(job: Pick<JobStartRow, "result">): boolean {
  const r = job.result;
  return Boolean(r && ["suggested", "confirmed", "conversation", "started", "completed", "blocked"].includes(r.decision) && !r.accepted_by && !r.rejected_by);
}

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
 * Where a person can move this job from the AI result, or null (same rules as the
 * server's accept, 20261231002900): contact (one side, both sides, or the old
 * "customer confirmed") on a Scheduled job -> Tech Conversate Cx; work started on a
 * Scheduled or Tech Conversate Cx job -> Job in Progress; "technician said
 * completed" on a Scheduled, Tech Conversate Cx or Job in Progress job -> Payment
 * Pending. Only results that are not applied, accepted or rejected yet.
 */
export function jobStartAcceptTarget(job: Pick<JobStartRow, "result" | "status" | "eligible">): JobStartTarget | null {
  const r = job.result;
  if (!r || r.applied || r.accepted_by || r.rejected_by || !job.eligible) return null;
  if ((r.decision === "suggested" || r.decision === "conversation" || r.decision === "confirmed") && job.status === "scheduled") return "tech_conversate_cx";
  if (r.decision === "started" && (job.status === "scheduled" || job.status === "tech_conversate_cx")) return "job_in_progress";
  if (r.decision === "completed" && ["scheduled", "tech_conversate_cx", "job_in_progress"].includes(job.status)) return "payment_pending";
  return null;
}
export const canAcceptJobStart = (job: Pick<JobStartRow, "result" | "status" | "eligible">) => jobStartAcceptTarget(job) !== null;

/** One plain sentence for the office team. */
export function jobStartSummary(job: Pick<JobStartRow, "result" | "status" | "status_source">): string {
  const r = job.result;
  if (!r) return "Not checked yet.";
  if (r.rejected_by) return `Marked wrong by ${r.rejected_by}. Nothing was changed by the AI result.`;
  if (r.decision === "completed") {
    if (r.applied) return "Technician said the job is completed. AI moved it to Payment Pending.";
    if (r.accepted_by) return `Accepted by ${r.accepted_by}. Payment Pending.`;
    if (r.after_problem) return "Technician said the job is completed after a problem was reported. Not moved — check both and move it to Payment Pending if right.";
    return r.mode === "on"
      ? "Technician said the job is completed. Waiting for approval — check it and move it to Payment Pending if right."
      : "Technician said the job is completed. Trial: not moved — check it and move it to Payment Pending if right.";
  }
  if (r.decision === "started") {
    const who = r.started_side === "technician" ? "Technician" : "Customer";
    if (r.applied) return `${who} said the work has started. AI moved it to Job in Progress.`;
    if (r.accepted_by) return `Accepted by ${r.accepted_by}. Job in Progress.`;
    if (r.after_problem) return `${who} said the work has started after a problem was reported. Not moved — check both and move it to Job in Progress if right.`;
    return r.mode === "on"
      ? `${who} said the work has started. Waiting for approval — check it and move it to Job in Progress if right.`
      : `${who} said the work has started. Trial: not moved — check it and move it to Job in Progress if right.`;
  }
  if (r.decision === "conversation") {
    if (r.applied) return "Technician and customer both said they talked. AI moved it to Tech Conversate Cx.";
    if (r.accepted_by) return `Accepted by ${r.accepted_by}. Tech Conversate Cx.`;
    return r.mode === "on"
      ? "Technician and customer both said they talked. Waiting for approval — move it to Tech Conversate Cx if right."
      : "Technician and customer both said they talked. Trial: not moved — move it to Tech Conversate Cx if right.";
  }
  if (r.decision === "confirmed") {
    // Before 2026-12-19 a customer's confirmation moved the job to Job in Progress.
    if (r.applied) return "Customer confirmed contact (old rule). AI moved the job to Job in Progress.";
    if (r.accepted_by) return `Accepted by ${r.accepted_by}.`;
    return "Customer confirmed contact (old rule). Check and move it to Tech Conversate Cx if right.";
  }
  if (r.decision === "suggested") {
    if (r.accepted_by) return `Accepted by ${r.accepted_by}. Tech Conversate Cx.`;
    return r.tech_quote
      ? "Only the technician said they talked (60%). Check and move it to Tech Conversate Cx if right."
      : "Only the customer said the technician contacted them (60%). Check and move it to Tech Conversate Cx if right.";
  }
  if (r.decision === "blocked") {
    const who = r.block_side === "technician" ? "Technician" : "Customer";
    return `${who} reported a problem. Nothing was changed.`;
  }
  if (r.decision === "needs_review") return "AI could not back up what it found. Check the chats.";
  if (r.decision === "unavailable") return "AI check unavailable. It will retry.";
  if (job.status === "job_in_progress") return "In progress. The technician has not said the job is completed yet.";
  if (job.status === "tech_conversate_cx") return "They have talked. Nobody has said the work started yet.";
  return "Neither the technician nor the customer has confirmed yet.";
}
