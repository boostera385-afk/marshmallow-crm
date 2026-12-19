import { describe, expect, it } from "vitest";
import type { ActiveAlert } from "@/lib/active-alerts";
import { isAlertOfKind } from "@/lib/active-alerts";
import { AI_JOB_ALERT_KINDS, buildAiJobAlertItems, canMoveSuggestion, isApprovalAlert, suggestionTarget } from "@/lib/ai-job-alerts";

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
  it("offers Move only for an approval on a lead still in a status it applies to", () => {
    expect(canMoveSuggestion({ kind: "ai_job_suggestion", leadId: "lead-1", leadStatus: "scheduled" })).toBe(true);
    expect(canMoveSuggestion({ kind: "ai_job_suggestion", leadId: "lead-1", leadStatus: "tech_conversate_cx" })).toBe(true);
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

// Manager's request (2026-12-19, 20261231002900).
describe("Tech Conversate Cx and Job delayed alerts", () => {
  it.each([
    ["ai_conversate_suggestion", "scheduled", "tech_conversate_cx"], ["ai_conversate_suggestion", "tech_conversate_cx", null],
    ["ai_conversate_suggestion", "job_in_progress", null],
    ["ai_job_suggestion", "tech_conversate_cx", "job_in_progress"],
    ["ai_payment_suggestion", "tech_conversate_cx", "payment_pending"],
    ["ai_tech_conversate", "tech_conversate_cx", null], ["ai_tech_conversate", "scheduled", null],
  ] as const)("%s on a %s lead -> %s", (kind, leadStatus, target) => {
    expect(suggestionTarget({ kind, leadId: "lead-1", leadStatus })).toBe(target);
  });
  it("only the three approval kinds ask a person to move the job", () => {
    expect(AI_JOB_ALERT_KINDS.filter(isApprovalAlert)).toEqual(["ai_job_suggestion", "ai_payment_suggestion", "ai_conversate_suggestion"]);
  });
  it("keeps the new kinds in the pop-up cards; a stray 'Job delayed' row (dropped idea) is never shown", () => {
    const items = buildAiJobAlertItems([
      alert("d", "ai_tech_conversate", "lead-1", "2026-12-19T10:00:00Z"), alert("e", "ai_conversate_suggestion", "lead-1", "2026-12-19T11:00:00Z"),
      alert("f", "ai_job_delayed", "lead-1", "2026-12-19T12:00:00Z"),
    ], [lead]);
    expect(items.map((item) => item.kind)).toEqual(["ai_conversate_suggestion", "ai_tech_conversate"]);
    expect(AI_JOB_ALERT_KINDS).not.toContain("ai_job_delayed");
    expect(isAlertOfKind({ kind: "ai_tech_conversate" }, "ai_tech_conversate")).toBe(true);
  });
});
