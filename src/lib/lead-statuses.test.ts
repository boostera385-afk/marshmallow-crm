import { describe, expect, it } from "vitest";
import { getDefaultVisibleStatuses } from "@/lib/access";
import { ALL_LEAD_STATUSES, STATUS_LABELS, canChangeStatus, canSaveLeadStatus, viewOnlyStatus } from "@/lib/constants";
import { statusStage } from "@/lib/lead-department-analytics";
import { LEAD_STATUS_CONFIG } from "@/types";

describe("payment outcome status choices", () => {
  it("only offers payment outcomes to Admin and Processor", () => {
    for (const role of ["admin", "processor", "customer_service", "cs_admin", "opr", "opr_admin"]) {
      for (const status of ["paid", "partial_paid"] as const) {
        expect(canChangeStatus(role, status)).toBe(role === "admin" || role === "processor");
      }
    }
  });
});

describe("post-visit confirmation status", () => {
  it("is a real status with a label", () => {
    expect(ALL_LEAD_STATUSES).toContain("post_visit_confirmation");
    expect(STATUS_LABELS.post_visit_confirmation).toBe("Post Visit Confirmation");
    expect(LEAD_STATUS_CONFIG.post_visit_confirmation.label).toBe("Post Visit Confirmation");
  });

  it("can be set by Admin, CS, CS Admin and Processor", () => {
    for (const role of ["admin", "customer_service", "cs_admin", "processor"] as const) {
      expect(canChangeStatus(role, "post_visit_confirmation")).toBe(true);
    }
  });

  it("cannot be set by Operators", () => {
    expect(canChangeStatus("opr", "post_visit_confirmation")).toBe(false);
  });

  it("is visible by default to the roles that set it", () => {
    for (const role of ["admin", "customer_service", "cs_admin", "processor"] as const) {
      expect(getDefaultVisibleStatuses(role).has("post_visit_confirmation")).toBe(true);
    }
  });
});

describe("quote updated status", () => {
  it("can be set by Admin, Processor and CS Admin, who finish the quote after Quotes to Send", () => {
    for (const role of ["admin", "processor", "cs_admin"] as const) {
      expect(canChangeStatus(role, "quote_updated")).toBe(true);
    }
  });

  it("cannot be set by CS, Operators or a missing role", () => {
    for (const role of ["customer_service", "opr", "opr_admin", null]) {
      expect(canChangeStatus(role, "quote_updated")).toBe(false);
    }
  });
});

describe("quote approved - awaiting status", () => {
  const status = "quote_approved_awaiting" as const;

  it("is a real status with the requested name everywhere", () => {
    expect(ALL_LEAD_STATUSES.indexOf(status)).toBe(ALL_LEAD_STATUSES.indexOf("post_visit_quote_sent_waiting") + 1);
    expect(STATUS_LABELS[status]).toBe("Quote Approved – Awaiting");
    expect(LEAD_STATUS_CONFIG[status].label).toBe("Quote Approved – Awaiting");
    expect(statusStage(status)).toBe("booked");
  });

  it("is set by Admin, CS Admin and CS only", () => {
    for (const role of ["admin", "cs_admin", "customer_service"]) expect(canChangeStatus(role, status)).toBe(true);
    for (const role of ["processor", "opr", "opr_admin", null]) expect(canChangeStatus(role, status)).toBe(false);
  });

  it("is seen by the office and Processors, not by Operators", () => {
    for (const role of ["admin", "cs_admin", "customer_service", "processor"] as const) expect(getDefaultVisibleStatuses(role).has(status)).toBe(true);
    for (const role of ["opr", "opr_admin"] as const) expect(getDefaultVisibleStatuses(role).has(status)).toBe(false);
  });

  it("lets a Processor save other details on such a lead, but not move a lead into it", () => {
    expect(canSaveLeadStatus("processor", status, status)).toBe(true);
    expect(canSaveLeadStatus("processor", status, "scheduled")).toBe(false);
    expect(canSaveLeadStatus("processor", "scheduled", status)).toBe(true);
    expect(canSaveLeadStatus("opr", status, status)).toBe(false);
    expect(viewOnlyStatus("processor", status)).toBe(status);
    expect(viewOnlyStatus("customer_service", status)).toBeNull();
    // Unchanged for every other status.
    expect(canSaveLeadStatus("processor", "quote_sent_waiting", "quote_sent_waiting")).toBe(false);
  });
});
