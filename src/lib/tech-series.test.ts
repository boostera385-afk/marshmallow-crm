import { describe, expect, it, vi } from "vitest";
import type { Lead } from "@/types";
import { canSaveTechSeries, canSeeTechSeries, matchesSeriesSearch, parseSeriesNumber, parseSeriesSearch, scheduleChangedSinceCopy, techSeriesActivityText } from "./tech-series";

vi.mock("@/integrations/supabase/client", () => ({ supabase: {} }));

const lead = (fields: Partial<Lead> = {}) => ({
  status: "scheduled", scheduled_date: "2026-11-09", scheduled_time_start: "09:00:00", scheduled_time_end: "11:00:00",
  tech_message_schedule: { date: "2026-11-09", start: "09:00", end: "11:00", at: "2026-11-08T10:00:00Z", by_name: "P" }, ...fields,
}) as Lead;

describe("Customer # series", () => {
  it("lets only Admin and Processor save, and hides it with the technician details", () => {
    const roles = ["admin", "processor", "customer_service", "cs_admin", "opr", "opr_admin"] as const;
    expect(roles.filter(canSaveTechSeries)).toEqual(["admin", "processor"]);
    expect(roles.filter(canSeeTechSeries)).toEqual(["admin", "processor", "customer_service", "opr_admin"]);
    expect(canSeeTechSeries(null)).toBe(false);
  });
  it.each([["5", 5], ["#5", 5], [" # 12 ", 12], ["0", null], ["12345", null], ["5A", null], ["", null]])("reads %j as %j", (text, number) => {
    expect(parseSeriesNumber(text)).toBe(number);
  });
  it("searches #5 exactly and #5 John by technician", () => {
    const john = { tech_series_number: 5, tech_name: "John Synthetic" };
    expect(matchesSeriesSearch(john, parseSeriesSearch("#5")!)).toBe(true);
    expect(matchesSeriesSearch(john, parseSeriesSearch("#5 john")!)).toBe(true);
    expect(matchesSeriesSearch(john, parseSeriesSearch("#5 mary")!)).toBe(false);
    expect(matchesSeriesSearch({ tech_series_number: 55, tech_name: null }, parseSeriesSearch("#5")!)).toBe(false);
    for (const ordinary of ["5", "LD-5", "john", "apt #5", "#"]) expect(parseSeriesSearch(ordinary)).toBeNull();
  });
  it("warns only when the schedule really changed and the visit is still ahead", () => {
    expect(scheduleChangedSinceCopy(lead())).toBe(false);
    expect(scheduleChangedSinceCopy(lead({ scheduled_time_start: "10:00:00" }))).toBe(true);
    expect(scheduleChangedSinceCopy(lead({ scheduled_date: null, scheduled_time_start: null, scheduled_time_end: null }))).toBe(true);
    expect(scheduleChangedSinceCopy(lead({ scheduled_date: "2026-11-10", status: "paid" }))).toBe(false);
    expect(scheduleChangedSinceCopy(lead({ scheduled_date: "2026-11-10", tech_message_schedule: null }))).toBe(false);
    // A malformed stored value is ignored, never shown as a false warning or a crash.
    for (const broken of ["x", [], {}, 5]) expect(scheduleChangedSinceCopy(lead({ scheduled_date: "2026-11-10", tech_message_schedule: broken }))).toBe(false);
  });
  it("describes saves and clears in the activity log", () => {
    expect(techSeriesActivityText("tech_series_saved", { series_number: 6, previous_number: 5, schedule: { date: "2026-11-09", start: "09:00", end: "11:00" } }))
      .toBe("saved Customer #6 (was #5) for MONDAY 9th November between 9:00am-11:00am");
    expect(techSeriesActivityText("tech_series_cleared", { series_number: 6 })).toBe("changed the technician and cleared Customer #6");
    expect(techSeriesActivityText("updated", {})).toBeNull();
  });
});
