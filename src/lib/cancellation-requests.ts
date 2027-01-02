import { supabase } from "@/integrations/supabase/client";
import { z } from "zod";
import type { AppRole, Lead, LeadCancellationRequest, LeadStatus } from "@/types";
import { logActivity } from "@/lib/activity";
import { optimizeImageForUpload } from "@/lib/image-upload";
import { updateLeadById } from "@/lib/lead-updates";
import type { ReviewActionLead } from "@/lib/request-page-leads";

export const CANCELLATION_REQUEST_STATUS: LeadStatus = "cancellation_requested";

type CreateCancellationRequestArgs = {
  lead: Lead;
  userId: string;
  userName?: string | null;
  requesterRole: AppRole;
  comment: string;
  proof?: string | null;
  proofImage?: File | null;
  aiReasonCode?: string;
  aiReasonApplied?: boolean;
  aiSuggestedReason?: string;
};

type ReviewCancellationRequestArgs = {
  request: LeadCancellationRequest;
  // Only the fields the review actually reads, so callers can join leads with
  // a narrow projection (see src/lib/request-page-leads.ts). A full Lead
  // still satisfies this.
  lead: ReviewActionLead;
  reviewerRole: AppRole;
  action: "approved" | "rejected";
  reviewNote?: string | null;
};

const cancellationRequestsTable = () => supabase.from("lead_cancellation_requests");

export const canCreateCancellationRequest = (role?: AppRole | null) =>
  role === "customer_service" || role === "processor" || role === "cs_admin";

export const canReviewCancellationRequest = (role: AppRole | null | undefined, request?: LeadCancellationRequest | null) => {
  if (!request || request.status !== "pending") return false;
  if (role === "admin") return true;
  // CS Admin decides Customer Service requests only, never a CS Admin's (including their
  // own) or a Processor's. marshmallow_private.cancellation_review enforces the same rule.
  if (role === "cs_admin") return request.requested_by_role === "customer_service";
  return role === "processor" && (request.requested_by_role === "customer_service" || request.requested_by_role === "cs_admin");
};

export const getCancellationApproverRoles = (requesterRole: AppRole): AppRole[] => {
  if (requesterRole === "processor") return ["admin"];
  if (requesterRole === "customer_service") return ["admin", "processor", "cs_admin"];
  return ["admin", "processor"];
};

const APPROVER_LABEL: Partial<Record<AppRole, string>> = { admin: "Admin", processor: "Processor", cs_admin: "CS Admin" };

/** "Waiting for Admin or Processor approval": shown to people who cannot decide the request. */
export const cancellationWaitingText = (requesterRole: AppRole) =>
  `Waiting for ${getCancellationApproverRoles(requesterRole).map((role) => APPROVER_LABEL[role]).join(", ").replace(/, ([^,]+)$/, " or $1")} approval`;

export async function fetchPendingCancellationRequest(leadId: string): Promise<LeadCancellationRequest | null> {
  const { data, error } = await cancellationRequestsTable()
    .select("*")
    .eq("lead_id", leadId)
    .eq("status", "pending")
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();

  if (error || !data) return null;

  const request = data as unknown as LeadCancellationRequest;
  const snapshotName = (data as { requested_by_name?: string | null }).requested_by_name || null;

  if (request.requested_by) {
    const { data: profile } = await supabase
      .from("profiles_public" as never)
      .select("full_name")
      .eq("id", request.requested_by)
      .maybeSingle();

    request.requester_name = (profile as { full_name?: string } | null)?.full_name || snapshotName;
  } else {
    request.requester_name = snapshotName;
  }

  return request;
}

/**
 * The most recent cancellation request for a lead, whatever its outcome.
 *
 * The reason a lead was cancelled only ever lived on the request row, so a cancelled lead had
 * nothing to show for it. Reading the newest row back surfaces that reason for leads cancelled
 * before this existed as well as new ones.
 */
export async function fetchLatestCancellationRequest(leadId: string): Promise<LeadCancellationRequest | null> {
  const { data, error } = await cancellationRequestsTable()
    .select("*")
    .eq("lead_id", leadId)
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();

  if (error || !data) return null;

  const request = data as unknown as LeadCancellationRequest;
  const snapshotName = (data as { requested_by_name?: string | null }).requested_by_name || null;

  const ids = [request.requested_by, request.reviewed_by].filter(
    (id): id is string => typeof id === "string" && id.length > 0,
  );

  if (ids.length > 0) {
    const { data: profiles } = await supabase
      .from("profiles_public" as never)
      .select("id, full_name")
      .in("id", ids);

    const names = new Map(
      ((profiles ?? []) as { id: string; full_name?: string | null }[]).map((p) => [p.id, p.full_name]),
    );

    request.requester_name = (request.requested_by ? names.get(request.requested_by) : null) || snapshotName;
    request.reviewer_name = (request.reviewed_by ? names.get(request.reviewed_by) : null) || null;
  } else {
    request.requester_name = snapshotName;
  }

  return request;
}

export async function createCancellationRequest({
  lead,
  userId,
  userName,
  requesterRole,
  comment,
  proof,
  proofImage,
  aiReasonCode,
  aiReasonApplied,
  aiSuggestedReason,
}: CreateCancellationRequestArgs): Promise<LeadCancellationRequest> {
  const cleanComment = comment.trim();
  const cleanProof = proof?.trim() || null;
  let proofImagePath: string | null = null;

  if (!cleanComment) throw new Error("Cancellation comment is required");
  if (!canCreateCancellationRequest(requesterRole)) {
    throw new Error("Only CS, CS Admin, and Processor can create cancellation requests");
  }

  const { data: existing } = await cancellationRequestsTable()
    .select("*")
    .eq("lead_id", lead.id)
    .eq("status", "pending")
    .maybeSingle();

  if (existing) {
    throw new Error("This lead already has a pending cancellation request");
  }

  if (proofImage) {
    const optimized = await optimizeImageForUpload(proofImage);
    const ext = optimized.name.split(".").pop() || "jpg";
    proofImagePath = `cancellation-requests/${lead.id}_${Date.now()}.${ext}`;
    const { error: uploadError } = await supabase.storage.from("lead-photos").upload(proofImagePath, optimized);
    if (uploadError) throw uploadError;
  }

  const { data, error } = await cancellationRequestsTable()
    .insert({
      lead_id: lead.id,
      previous_status: lead.status,
      requested_by: userId,
      requested_by_name: userName || null,
      requested_by_role: requesterRole,
      comment: cleanComment,
      proof: cleanProof,
      proof_image_path: proofImagePath,
      status: "pending",
      ai_reason_code: aiReasonCode || null,
      ai_reason_applied: aiReasonApplied || false,
      ai_suggested_reason: aiSuggestedReason || null,
      ai_suggested_at: aiReasonCode ? new Date().toISOString() : null,
    } as never)
    .select("*")
    .single();

  if (error) throw error;

  await updateLeadById(lead.id, {
      status: CANCELLATION_REQUEST_STATUS,
      cs_tag: null,
      last_edited_by: userId,
      last_edited_by_name: userName || null,
      updated_at: new Date().toISOString(),
      last_edited_at: new Date().toISOString(),
    });

  // Approvers are notified by the database (lead_cancellation_requests_notify),
  // using the same rule as getCancellationApproverRoles.
  await logActivity(userId, "cancellation_requested", "lead", lead.id, {
    target_name: lead.job_id,
    customer_name: lead.customer_name,
    job_id: lead.job_id,
    requested_by_role: requesterRole,
    comment: cleanComment,
    proof: cleanProof,
    proof_image_path: proofImagePath,
    status_from: lead.status,
    status_to: CANCELLATION_REQUEST_STATUS,
  });

  return data as unknown as LeadCancellationRequest;
}

const reviewResultSchema = z.object({ saved: z.literal(true), id: z.string(), status: z.string().min(1) });

/**
 * Approves or rejects a request. The server saves the request, the lead and the
 * audit row together, and derives the reviewer and the restored status itself.
 */
export async function reviewCancellationRequest({
  request,
  lead,
  reviewerRole,
  action,
  reviewNote,
}: ReviewCancellationRequestArgs) {
  if (!canReviewCancellationRequest(reviewerRole, request)) {
    throw new Error("You do not have permission to review this cancellation request");
  }

  const { data, error } = await supabase.rpc("workflow_requests", {
    p_input: {
      kind: "cancellation", action: "review", leadId: lead.id,
      requestId: request.id, decision: action, comment: reviewNote?.trim() || null,
    },
  });
  if (error) throw new Error(error.message || "Cancellation review was not confirmed. Please retry.");
  const parsed = reviewResultSchema.safeParse(data);
  if (!parsed.success) throw new Error("Cancellation review was not confirmed. Please retry.");
  return parsed.data;
}
