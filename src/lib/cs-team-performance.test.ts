import { describe, expect, it } from "vitest";
import { cancelRateText, conversionBand } from "./cs-team-performance";

describe("conversionBand", () => {
  it.each([
    [100, 12, "good"],
    [100, 30, "good"],
    [100, 11, "fair"],
    [100, 6, "fair"],
    [100, 5, "low"],
    [100, 0, "low"],
    [20, 0, "low"],
    [19, 19, "insufficient"],
    [0, 0, "insufficient"],
  ] as const)("%i leads with %i completed is %s", (totalAdded, completed, band) => {
    expect(conversionBand({ totalAdded, completed })).toBe(band);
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
