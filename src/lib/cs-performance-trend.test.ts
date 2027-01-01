import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  fetchCsPerformanceTrend, formatTrendValue, initialSeries, isLowSample, lastFullMonthChange, rankMembers, teamAverage, toggleSeries,
  trendMembers, trendMonths, trendRange, trendRowsFromLeads, trendValue, type CsTrendRow,
} from "./cs-performance-trend";

const rpc = vi.hoisted(() => vi.fn());
vi.mock("@/integrations/supabase/client", () => ({ supabase: { rpc } }));

const row = (id: string, month: string, totalAdded: number, completed: number, cancelled = 0): CsTrendRow =>
  ({ id, name: id, role: "CS", month, totalAdded, engaged: totalAdded, scheduled: completed, completed, cancelled });
const now = new Date(2026, 11, 31, 15);

describe("months", () => {
  it("ends with the current month and crosses years, even from a 31st", () => {
    expect(trendMonths(now, 3)).toEqual(["2026-10", "2026-11", "2026-12"]);
    expect(trendMonths(new Date(2027, 1, 28), 4)).toEqual(["2026-11", "2026-12", "2027-01", "2027-02"]);
  });
  it("loads from the first day of the twelfth month", () => {
    const { startMs, endMs } = trendRange(now);
    expect(new Date(startMs)).toEqual(new Date(2026, 0, 1));
    expect(endMs).toBeGreaterThan(now.getTime());
  });
});

describe("values", () => {
  const members = trendMembers([row("a", "2026-10", 1000, 100), row("a", "2026-11", 500, 100), row("b", "2026-11", 100, 50), row("a", "2026-01", 900, 0)], trendMonths(now, 3));
  const [a, b] = members;

  it("totals only the chosen months and leaves a gap, not 0%, where there were no leads", () => {
    expect(a.period.totalAdded).toBe(1500);
    expect(trendValue(b.byMonth["2026-10"], "conversion")).toBeNull();
    expect(trendValue(b.byMonth["2026-10"], "completed")).toBeNull();
    expect(trendValue(a.byMonth["2026-10"], "conversion")).toBe(10);
    expect(trendValue(row("z", "x", 20, 0), "conversion")).toBe(0);
  });
  it("averages rates over all leads and counts per active member", () => {
    const november = members.map((m) => m.byMonth["2026-11"]);
    expect(teamAverage(november, "conversion")).toBe(25); // 150 of 600, not the mean of 20% and 50%
    expect(teamAverage(november, "totalAdded")).toBe(300);
    expect(teamAverage([undefined], "conversion")).toBeNull();
  });
  it("marks low samples for rates only, and never lets one top the ranking", () => {
    expect(isLowSample(b.period, "conversion")).toBe(true);
    expect(isLowSample(b.period, "completed")).toBe(false);
    expect(isLowSample(row("z", "x", 249, 0), "conversion")).toBe(true);
    expect(isLowSample(row("z", "x", 250, 0), "conversion")).toBe(false);
    expect(rankMembers([b, a], "conversion").map((m) => m.id)).toEqual(["a", "b"]);
    expect(rankMembers([b, a], "completed").map((m) => m.id)).toEqual(["a", "b"]);
  });
  it("compares the last two finished months, not the one in progress", () => {
    const [m] = trendMembers([row("a", "2026-10", 300, 30), row("a", "2026-11", 300, 45), row("a", "2026-12", 300, 3)], trendMonths(now, 3));
    expect(lastFullMonthChange(m, trendMonths(now, 3), "conversion")).toMatchObject({ month: "2026-11", previous: "2026-10", from: 10, to: 15, difference: 5 });
    const [flat] = trendMembers([row("a", "2026-10", 3000, 300), row("a", "2026-11", 3001, 301)], trendMonths(now, 3));
    expect(lastFullMonthChange(flat, trendMonths(now, 3), "conversion")).toMatchObject({ difference: 0 });
    expect(lastFullMonthChange(b, trendMonths(now, 3), "conversion")).toBeNull();
    const [small] = trendMembers([row("a", "2026-10", 249, 25), row("a", "2026-11", 300, 42)], trendMonths(now, 3));
    expect(lastFullMonthChange(small, trendMonths(now, 3), "conversion")).toBe("too_few");
  });
  it("formats missing values as a dash", () => {
    expect(formatTrendValue(null, "conversion")).toBe("—");
    expect(formatTrendValue(12.345, "conversion")).toBe("12.3%");
    expect(formatTrendValue(1234, "totalAdded")).toBe("1,234");
  });
});

describe("line colours", () => {
  it("keeps each person's colour when others are hidden, and after being shown again", () => {
    let state = initialSeries(["a", "b", "c"]);
    state = toggleSeries(state, "a");
    expect(state).toEqual({ on: ["b", "c"], slots: { a: 0, b: 1, c: 2 } });
    expect(toggleSeries(state, "a").slots).toEqual({ a: 0, b: 1, c: 2 });
  });
  it("never shows more than 8 lines or repeats a colour", () => {
    const ids = "abcdefghij".split("");
    const start = initialSeries(ids);
    expect(start.on).toHaveLength(8);
    expect(toggleSeries(start, "i")).toBe(start);
    let state = toggleSeries(toggleSeries(start, "c"), "i");
    expect(state.slots.i).toBe(2);
    state = toggleSeries(toggleSeries(state, "a"), "c");
    expect(new Set(state.on.map((id) => state.slots[id])).size).toBe(8);
  });
});

describe("rows from readable leads", () => {
  it("counts CS and CS Admin leads by person, not by name, and ignores everyone else", () => {
    const at = new Date(2026, 10, 5).toISOString();
    const lead = (created_by: string | null, status: string) => ({ created_at: at, status, created_by });
    const rows = trendRowsFromLeads(
      [lead("u1", "paid"), lead("u1", "needs_quote"), lead("u2", "cancelled"), lead("admin", "paid"), lead(null, "paid")],
      new Map([["u1", "customer_service"], ["u2", "cs_admin"], ["admin", "admin"]]), new Map([["u1", "Sam"], ["u2", "Sam"]]),
    );
    expect(rows).toEqual([
      { id: "u1", name: "Sam", role: "CS", month: "2026-11", totalAdded: 2, engaged: 1, scheduled: 1, completed: 1, cancelled: 0 },
      { id: "u2", name: "Sam", role: "CS Admin", month: "2026-11", totalAdded: 1, engaged: 1, scheduled: 0, completed: 0, cancelled: 1 },
    ]);
  });
});

describe("fetchCsPerformanceTrend", () => {
  beforeEach(() => rpc.mockReset());
  const raw = { month: "2026-11-01", member_id: "u", member_name: null, member_role: "cs_admin", total_added: "3", engaged: 2, scheduled: 1, completed: 1, cancelled: 0 };
  it("reads the database months without shifting them", async () => {
    rpc.mockResolvedValue({ data: [raw], error: null });
    expect(await fetchCsPerformanceTrend(0, 1)).toEqual([{ month: "2026-11", id: "u", name: "Unknown CS Agent", role: "CS Admin", totalAdded: 3, engaged: 2, scheduled: 1, completed: 1, cancelled: 0 }]);
    expect(rpc).toHaveBeenCalledWith("cs_team_performance_trend", { p_start: expect.any(String), p_end: expect.any(String), p_timezone: expect.any(String) });
  });
  it("rejects malformed counts instead of drawing them", async () => {
    rpc.mockResolvedValue({ data: [{ ...raw, completed: -1 }], error: null });
    await expect(fetchCsPerformanceTrend(0, 1)).rejects.toThrow("unexpected data");
  });
});
