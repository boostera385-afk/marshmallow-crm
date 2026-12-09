import { describe, expect, it } from "vitest";
import type { ActiveAlert } from "@/lib/active-alerts";
import { isAlertOfKind } from "@/lib/active-alerts";
import { buildAiJobAlertItems, canMoveSuggestion, suggestionTarget } from "@/lib/ai-job-alerts";

const alert = (id: string, kind: string, lead: string | null, at: string): ActiveAlert =>
  ({ id, kind, lead_id: lead, title: "[AI] Suggestion: Job in Progress", message: `message ${id}`, created_at: at, read: false });
const lead = { id: "lead-1", job_id: "MM-1", customer_name: "Jane", status: "scheduled", tech_name: "Sam", service_type: "AC Repair" };

describe("AI job alerts", () => {
  it("makes one card per kind and lead, newest first, with the lead's current details", () => {
    const items = buildAiJobAlertItems([
      alert("a", "ai_job_suggestion", "lead-1", "2026-12-09T10:00:00Z"),
      alert("b", "ai_job_suggestion", "lead-1", "2026-12-09T11:00:00Z"),
      alert("c", "ai_payment_pending", "lead-2", "2026-12-09T12:00:00Z"),
    ], [lead]);
    expect(items.map((item) => [item.kind, item.notificationIds])).toEqual([["ai_payment_pending", ["c"]], ["ai_job_suggestion", ["b", "a"]]]);
    expect(items[1]).toMatchObject({ jobId: "MM-1", customerName: "Jane", leadStatus: "scheduled", message: "message b" });
    // Lead details could not be read: the alert still shows, nothing can be moved.
    expect(items[0]).toMatchObject({ customerName: "Lead", leadStatus: null });
    expect(canMoveSuggestion(items[0])).toBe(false);
  });
  it("leaves out dismissed alerts and other kinds", () => {
    const items = buildAiJobAlertItems([alert("a", "ai_job_suggestion", "lead-1", "2026-12-09T10:00:00Z"), alert("x", "job_in_progress", "lead-1", "2026-12-09T10:00:00Z")], [lead], new Set(["a"]));
    expect(items).toEqual([]);
  });
  it("offers Move only for a suggestion on a lead that is still Scheduled", () => {
    expect(canMoveSuggestion({ kind: "ai_job_suggestion", leadId: "lead-1", leadStatus: "scheduled" })).toBe(true);
    expect(canMoveSuggestion({ kind: "ai_job_suggestion", leadId: "lead-1", leadStatus: "job_in_progress" })).toBe(false);
    expect(canMoveSuggestion({ kind: "ai_payment_pending", leadId: "lead-1", leadStatus: "scheduled" })).toBe(false);
  });
  it("Trial Payment Pending approval: offered from Scheduled or Job in Progress only", () => {
    expect(suggestionTarget({ kind: "ai_payment_suggestion", leadId: "lead-1", leadStatus: "job_in_progress" })).toBe("payment_pending");
    expect(suggestionTarget({ kind: "ai_payment_suggestion", leadId: "lead-1", leadStatus: "scheduled" })).toBe("payment_pending");
    expect(suggestionTarget({ kind: "ai_payment_suggestion", leadId: "lead-1", leadStatus: "payment_pending" })).toBeNull();
    expect(suggestionTarget({ kind: "ai_payment_suggestion", leadId: "lead-1", leadStatus: "paid" })).toBeNull();
    expect(suggestionTarget({ kind: "ai_payment_suggestion", leadId: null, leadStatus: "job_in_progress" })).toBeNull();
    expect(suggestionTarget({ kind: "ai_job_suggestion", leadId: "lead-1", leadStatus: "scheduled" })).toBe("job_in_progress");
  });
  it("realtime rows are matched by kind, and the Job in Progress reminder is not an AI alert", () => {
    expect(isAlertOfKind({ kind: "ai_job_suggestion" }, "ai_job_suggestion")).toBe(true);
    expect(isAlertOfKind({ kind: "job_in_progress", title: "[Reminder] Job in Progress" }, "ai_job_suggestion")).toBe(false);
    expect(isAlertOfKind({ kind: null, title: "[AI] Suggestion: Job in Progress" }, "job_in_progress")).toBe(true);
  });
});
