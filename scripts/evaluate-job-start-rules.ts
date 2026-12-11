// Offline replay of the AI Job in Progress rules against labelled cases (JSON,
// the RuleCase shape in scripts/job-start-eval.ts). Reads a local file only, sends
// nothing anywhere and prints counts and case ids — never chat text.
// Usage: npx vite-node scripts/evaluate-job-start-rules.ts -- [cases.json]
// Default: scripts/fixtures/job-start-rule-cases.json (synthetic, from the
// 2026-12-11 trial review). Exit code 1 when any labelled case is not met.
import { readFileSync } from "node:fs";
import { evaluateRules, type RuleCase } from "./job-start-eval";

const file = process.argv.slice(2).find((arg) => arg.endsWith(".json")) ?? "scripts/fixtures/job-start-rule-cases.json";
const cases = JSON.parse(readFileSync(file, "utf8")) as RuleCase[];
const report = evaluateRules(cases);
console.log(`${report.cases} cases`);
console.table(Object.fromEntries(Object.entries(report.signals).map(([signal, s]) => [signal, s])));
for (const failure of report.failures) console.log(`NOT MET ${failure.id}: ${failure.signal} expected ${failure.expected}, rules said ${failure.got}`);
if (report.failures.length) process.exitCode = 1;
