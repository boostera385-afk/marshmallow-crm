import { describe, expect, it } from "vitest";
import { cancelRateText, conversionBand, CS_COLUMN_FORMULAS, csStatusCounts } from "./cs-team-performance";

describe("conversionBand", () => {
  it.each([
    [300, 36, "good"],
    [300, 90, "good"],
    [300, 35, "fair"],
    [300, 18, "fair"],
    [300, 17, "low"],
    [300, 0, "low"],
    [250, 30, "good"],
    [250, 0, "low"],
    [249, 249, "insufficient"],
    [0, 0, "insufficient"],
  ] as const)("%i leads with %i completed is %s", (totalAdded, completed, band) => {
    expect(conversionBand({ totalAdded, completed })).toBe(band);
  });
});

describe("csStatusCounts", () => {
  it.each([
    ["needs_quote", 0, 0, 0, 0],
    ["waiting_complete_details", 0, 0, 0, 0],
    ["need_tech", 1, 0, 0, 0],
    ["scheduled", 1, 1, 0, 0],
    ["tech_conversate_cx", 1, 1, 0, 0],
    ["job_in_progress", 1, 1, 0, 0],
    ["partial_paid", 1, 1, 1, 0],
    ["paid", 1, 1, 1, 0],
    ["cancelled", 1, 0, 0, 1],
    ["cancellation_requested", 1, 0, 0, 0],
  ])("%s", (status, engaged, scheduled, completed, cancelled) => {
    expect(csStatusCounts(status)).toEqual({ engaged, scheduled, completed, cancelled });
  });
});

describe("CS_COLUMN_FORMULAS", () => {
  it("states the rules in the CRM's own status names", () => {
    expect(CS_COLUMN_FORMULAS.engaged.formula).toBe('Total Added − leads still in "Needs Quote" or "Waiting Complete Details"');
    expect(CS_COLUMN_FORMULAS.scheduled.formula).toBe("Leads now in Scheduled, Tech Conversate Cx, Job in Progress, Job Done, Partial Paid or Paid");
    expect(CS_COLUMN_FORMULAS.completed.formula).toBe("Leads now in Job Done, Partial Paid or Paid");
    expect(CS_COLUMN_FORMULAS.conversionRate.formula).toContain("from 250 leads");
  });
});

describe("cancelRateText", () => {
  it("states the cancelled share of the member's leads", () => {
    expect(cancelRateText({ totalAdded: 354, cancelled: 98 })).toBe("98 of 354 leads cancelled (27.7%)");
    expect(cancelRateText({ totalAdded: 0, cancelled: 0 })).toBe("0 of 0 leads cancelled (0.0%)");
  });

  it("returns nothing when the count is unavailable", () => {
    expect(cancelRateText({ totalAdded: 10, cancelled: null })).toBeNull();
  });
});
