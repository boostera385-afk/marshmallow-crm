import { describe, expect, it } from "vitest";
import { LEAD_STATUS_CONFIG } from "@/types";
import { STATUS_COLORS, STATUS_DOT_COLORS } from "./constants";
import { statusTone } from "./status-colors";
import { gradientHues, minTextContrast } from "@/test/tailwind-contrast";

describe("status colours", () => {
  it("gives every status the same colour in the line, badge, dot, sidebar and filters", () => {
    for (const status of Object.keys(LEAD_STATUS_CONFIG) as (keyof typeof LEAD_STATUS_CONFIG)[]) {
      const tone = statusTone(status);
      const hue = /^bg-(\[#[0-9a-f]+\]|[a-z]+)/.exec(tone.dot)?.[1];
      expect(hue, status).toBeTruthy();
      expect(tone.line, status).toContain(`from-${hue}`);
      expect(tone.badge, status).toMatch(/(^| )bg-gradient-to-br /);
      expect(tone.badge, status).toContain(`from-${hue}`);
      expect(tone.block, status).toMatch(/^bg-gradient-to-r /);
      expect(tone.block, status).toMatch(/ text-\S+$/);
      expect(tone.block, status).toContain(`from-${hue}`);
      expect(STATUS_DOT_COLORS[status], status).toBe(tone.dot);
      expect(STATUS_COLORS[status], status).toBe(tone.badge);
    }
  });

  it("keeps badge and Schedule block text readable (WCAG AA 4.5:1) on both gradient stops", () => {
    for (const status of Object.keys(LEAD_STATUS_CONFIG)) {
      const tone = statusTone(status);
      for (const mode of ["light", "dark"] as const) {
        expect(minTextContrast(tone.badge, mode), `${status} badge, ${mode}`).toBeGreaterThanOrEqual(4.5);
      }
      // Blocks have no dark: classes, so the light reading is the only one.
      expect(minTextContrast(tone.block, "light"), `${status} block`).toBeGreaterThanOrEqual(4.5);
    }
  });

  it("keeps every gradient inside one hue, so a status never drifts towards another's colour", () => {
    for (const status of Object.keys(LEAD_STATUS_CONFIG)) {
      const tone = statusTone(status);
      if (tone === statusTone("needs_reschedule")) continue; // brown: hand-picked hex stops, checked by eye
      for (const [name, classes] of [["badge", tone.badge], ["block", tone.block]] as const) {
        for (const mode of ["light", "dark"] as const) {
          const [from, to] = gradientHues(classes, mode);
          expect(to, `${status} ${name} ${mode}`).toBe(from);
        }
      }
    }
  });

  it("keeps only Cancelled grey, and Scammed and Needs Reschedule apart from Urgent Job", () => {
    const grey = Object.keys(LEAD_STATUS_CONFIG).filter((status) => statusTone(status) === statusTone("cancelled"));
    expect(grey).toEqual(["cancelled"]);
    const dots = ["urgent_job", "scammed", "needs_reschedule"].map((status) => statusTone(status).dot);
    expect(new Set(dots).size).toBe(3);
    expect(statusTone("needs_reschedule").dot).not.toMatch(/red|rose/);
  });

  it("falls back to grey for an unknown or missing status", () => {
    expect(statusTone("from_a_newer_build")).toBe(statusTone("cancelled"));
    expect(statusTone(null)).toBe(statusTone("cancelled"));
  });
});
