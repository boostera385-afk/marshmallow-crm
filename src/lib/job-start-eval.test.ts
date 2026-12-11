// @vitest-environment node
// Regression gate for the AI Job in Progress rules (Phase 3 of the 2026-12-11
// trial review): every labelled case must be met, so a rule change can only
// ship when it does not do worse on the cases the review found.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { evaluateRules, ruleSignals, type RuleCase } from "../../scripts/job-start-eval";

const cases = JSON.parse(readFileSync("scripts/fixtures/job-start-rule-cases.json", "utf8")) as RuleCase[];

describe("job start rule replay", () => {
  it("meets every labelled case (no wrong line let through, no right line dropped)", () => {
    const report = evaluateRules(cases);
    expect(report.failures).toEqual([]);
    for (const score of Object.values(report.signals)) {
      expect(score.fp).toBe(0);
      expect(score.precision ?? 1).toBe(1);
      expect(score.recall ?? 1).toBe(1);
    }
  });
  it("covers each signal with positive and negative cases", () => {
    const report = evaluateRules(cases);
    for (const score of Object.values(report.signals)) {
      expect(score.tp).toBeGreaterThan(0);
      expect(score.tn).toBeGreaterThan(0);
    }
  });
  it("reports a case the rules miss", () => {
    const report = evaluateRules([{ id: "x", note: "a plan is never a completion", job: { customer_name: "Alice Sample" },
      tech: [["them", "Alice done tomorrow", "2026-12-03T10:00:00Z"]], expect: { completed: true } }]);
    expect(report.failures).toEqual([{ id: "x", signal: "completed", expected: true, got: false }]);
    expect(report.signals.completed).toMatchObject({ fn: 1, recall: 0 });
  });
  it("the fixture holds no real phone numbers (555 test numbers only)", () => {
    const text = JSON.stringify(cases);
    const phones = text.match(/\(?\b\d{3}\)?[\s.-]?\d{3}[\s.-]?\d{4}\b/g) ?? [];
    expect(phones.length).toBeGreaterThan(0);
    for (const phone of phones) expect(phone.replace(/\D/g, "")).toMatch(/^555/);
    expect(ruleSignals(cases[0])).toHaveProperty("completed");
  });
});
