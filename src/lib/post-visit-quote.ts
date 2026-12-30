import { supabase } from "@/integrations/supabase/client";
import { logActivity } from "@/lib/activity";
import { canChangeStatus } from "@/lib/constants";
import type { AppRole, Lead, LeadStatus } from "@/types";

/** The quote made after the technician's visit was sent; it is waiting to be approved. */
export const POST_VISIT_QUOTE_WAITING: LeadStatus = "post_visit_quote_sent_waiting";
/** That quote is approved; the job is waiting to be scheduled. */
export const QUOTE_APPROVED: LeadStatus = "quote_approved_awaiting";

/** Admin, CS Admin and CS approve a post-visit quote, and only while it is waiting. */
export function canApprovePostVisitQuote(role: AppRole | null | undefined, status: string | null | undefined): boolean {
  return status === POST_VISIT_QUOTE_WAITING && canChangeStatus(role, QUOTE_APPROVED);
}

/**
 * Moves a Post Visit-Quote Sent-Waiting lead to Quote Approved - Awaiting. The write is
 * conditional on the waiting status, so a second click, or a colleague who already moved
 * the lead, never overwrites the newer status. The agreed schedule is not touched.
 */
export async function approvePostVisitQuote({ lead, editor }: {
  lead: Pick<Lead, "id" | "job_id" | "customer_name">;
  editor: { id: string; name: string };
}): Promise<void> {
  const now = new Date().toISOString();
  const { data, error } = await supabase
    .from("leads")
    .update({
      status: QUOTE_APPROVED,
      cs_tag: null, // as for every status change
      last_edited_by: editor.id,
      last_edited_by_name: editor.name,
      updated_at: now,
      last_edited_at: now,
    } as never)
    .eq("id", lead.id)
    .eq("status", POST_VISIT_QUOTE_WAITING)
    .select("id");
  if (error) throw new Error("The quote approval was not saved. Please try again.");
  if (!data?.length) throw new Error("Nothing was changed: this lead has already moved on, or you cannot edit it. Refresh and check its status.");

  // The approval is saved; a failed log line must not report it as failed.
  try {
    await logActivity(editor.id, "status_changed", "lead", lead.id, {
      target_name: lead.job_id,
      customer_name: lead.customer_name,
      job_id: lead.job_id,
      status_from: POST_VISIT_QUOTE_WAITING,
      status_to: QUOTE_APPROVED,
      changes: { status: { before: POST_VISIT_QUOTE_WAITING, after: QUOTE_APPROVED } },
    });
  } catch (activityError) {
    console.warn("Quote approval was saved, but activity logging failed", activityError);
  }
}
