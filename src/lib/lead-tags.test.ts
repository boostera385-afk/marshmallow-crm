import { describe, expect, it } from "vitest";
import { getAssignableLeadTags, canAssignLeadTag, isScheduleTag, csTagPillClass } from "@/lib/lead-tags";

describe("lead tag role access", () => {
  it("allows CS and Admin to add Booked", () => {
    expect(getAssignableLeadTags("customer_service")).toContain("booked");
    expect(getAssignableLeadTags("admin")).toContain("booked");
    expect(getAssignableLeadTags("processor")).not.toContain("booked");
  });

  it("allows Processor, CS, and Admin to add Ready to schedule", () => {
    expect(getAssignableLeadTags("processor")).toEqual([
      "ready_to_schedule",
      "waiting_schedule_confirmation",
      "incomplete_details",
    ]);
    expect(getAssignableLeadTags("admin")).toContain("ready_to_schedule");
    expect(getAssignableLeadTags("customer_service")).toContain("ready_to_schedule");
  });
});

describe("incomplete details tag access", () => {
  it("is available to Processors and Admins", () => {
    expect(canAssignLeadTag("processor", "incomplete_details")).toBe(true);
    expect(canAssignLeadTag("admin", "incomplete_details")).toBe(true);
  });

  it("is available to anyone flagged as a Quotation Master", () => {
    expect(canAssignLeadTag("customer_service", "incomplete_details", { isQuotationMaster: true })).toBe(true);
  });

  it("is not available to CS Admins, plain CS, or Operators", () => {
    // CS Admins receive the Incomplete details alert; they do not raise it.
    expect(canAssignLeadTag("cs_admin", "incomplete_details")).toBe(false);
    expect(canAssignLeadTag("customer_service", "incomplete_details")).toBe(false);
    expect(canAssignLeadTag("opr", "incomplete_details")).toBe(false);
    expect(canAssignLeadTag("opr", "incomplete_details", { isQuotationMaster: true })).toBe(false);
  });

  it("is not listed twice when a role already carries it", () => {
    const tags = getAssignableLeadTags("admin", { isQuotationMaster: true });
    expect(tags.filter((t) => t === "incomplete_details")).toHaveLength(1);
  });

  it("is not a scheduling tag, so Operators do not pick it up", () => {
    expect(isScheduleTag("incomplete_details")).toBe(false);
    expect(isScheduleTag("booked")).toBe(true);
    expect(isScheduleTag(null)).toBe(false);
  });
});

describe("post-visit confirmation", () => {
  it("is a status now, not a tag any role can assign", () => {
    for (const role of ["admin", "customer_service", "cs_admin", "processor", "opr"] as const) {
      expect(getAssignableLeadTags(role, { isQuotationMaster: true }) as string[]).not.toContain(
        "post_visit_confirmation",
      );
    }
  });
});

describe("csTagPillClass", () => {
  it("shows Customer Require New Schedule in orange, apart from Waiting for CX (amber)", () => {
    const cls = csTagPillClass("confirmation_sent").split(" ");
    // Solid orange in light and dark mode (a translucent tint reads as brown on the dark card).
    expect(cls).toEqual(expect.arrayContaining(["bg-orange-500", "dark:bg-orange-500", "text-orange-950", "dark:text-orange-950"]));
    expect(cls.some((c) => /\/\d+$/.test(c))).toBe(false);
    expect(csTagPillClass("confirmation_sent")).not.toMatch(/amber/);
    expect(csTagPillClass("waiting_schedule_confirmation")).toContain("bg-amber-100");
  });
  it("keeps the other tags' colours and gives every tag its own", () => {
    expect(csTagPillClass("booked")).toContain("bg-emerald-100");
    expect(csTagPillClass("ready_to_schedule")).toContain("bg-indigo-100");
    expect(csTagPillClass("incomplete_details")).toContain("bg-rose-100");
    const all = ["booked", "ready_to_schedule", "incomplete_details", "confirmation_sent", "waiting_schedule_confirmation"].map(csTagPillClass);
    expect(new Set(all).size).toBe(all.length);
  });
  it("falls back to amber for an unknown tag", () => {
    expect(csTagPillClass("from_a_newer_build")).toBe(csTagPillClass("waiting_schedule_confirmation"));
  });
});
