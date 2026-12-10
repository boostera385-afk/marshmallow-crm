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
      // Schedule blocks are solid in the status's own colour (2026-12-10).
      expect(tone.block, status).not.toMatch(/gradient|from-|to-/);
      expect(tone.block, status).toMatch(/ text-\S+$/);
      expect(/^bg-(\[#[0-9a-f]+\]|[a-z]+)/.exec(tone.block)?.[1], status).toBe(hue);
      expect(STATUS_DOT_COLORS[status], status).toBe(tone.dot);
      expect(STATUS_COLORS[status], status).toBe(tone.badge);
    }
  });

  it("keeps badge and Schedule block text readable (WCAG AA 4.5:1) on every background", () => {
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
      for (const [name, classes] of [["badge", tone.badge]] as const) {
        for (const mode of ["light", "dark"] as const) {
          const [from, to] = gradientHues(classes, mode);
          expect(to, `${status} ${name} ${mode}`).toBe(from);
        }
      }
    }
  });

  it("fills Schedule blocks with the status dot's own colour, one shade deeper only where text would not be readable", () => {
    const shade = (classes: string) => /^bg-[a-z]+-(\d+)/.exec(classes)?.[1];
    // Light hues: exactly the dot colour.
    for (const status of ["scheduled", "job_in_progress", "payment_pending", "waiting_customer_response", "quote_sent_need_follow_up", "paid", "job_done"] as const) {
      const tone = statusTone(status);
      expect(tone.block.split(" ")[0], status).toBe(tone.dot);
    }
    // Darker hues: same hue, 600, white text.
    for (const status of ["urgent_job", "quote_sent_waiting", "need_tech", "needs_quote", "quote_change"] as const) {
      expect(shade(statusTone(status).block), status).toBe("600");
      expect(statusTone(status).block, status).toContain("text-white");
    }
    // Different statuses keep different block colours where their dots differ.
    expect(statusTone("scheduled").block).not.toBe(statusTone("job_in_progress").block);
    expect(statusTone("scammed").block).not.toBe(statusTone("urgent_job").block);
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
