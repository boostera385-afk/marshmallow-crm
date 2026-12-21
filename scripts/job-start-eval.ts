// Offline replay of the AI Job in Progress rules (_shared/job-start.ts) against
// labelled cases. The rules are the gate every AI claim must pass before the
// server re-checks it, so a rule that lets a wrong line through can move a job,
// and a rule that drops a right line makes the AI miss it.
// Pure: no network, no database. Used by scripts/evaluate-job-start-rules.ts and
// src/lib/job-start-eval.test.ts (the regression gate for rule changes).
import {
  buildJobStartTranscript, customerConfirms, techCompleted, techConfirms, workStarted,
  type JobStartCheck, type JobStartMessage,
} from "../supabase/functions/_shared/job-start";

export type Line = [from: "us" | "them", text: string, at: string];
export type Signal = "completed" | "tech_contact" | "customer_contact" | "work_started";
export interface RuleCase {
  id: string;
  /** Why the case is here (the review finding it reproduces). */
  note: string;
  job: Partial<Pick<JobStartCheck, "job_id" | "customer_name" | "address" | "city" | "customer_phone" | "other_jobs">> & { window_start?: string };
  /** The office's details message, as the server adds it (may be older than the last events). */
  tech_details?: Line;
  tech?: Line[];
  customer?: Line[];
  /** What a careful person reading the chats says. Signals left out are not scored. */
  expect: Partial<Record<Signal, boolean>>;
}
export interface SignalScore { tp: number; fp: number; fn: number; tn: number; precision: number | null; recall: number | null }
export interface RuleReport { cases: number; signals: Record<Signal, SignalScore>; failures: { id: string; signal: Signal; expected: boolean; got: boolean }[] }

const message = (side: string, [from, text, at]: Line, n: number): JobStartMessage => ({
  id: `${side}-${n}`, kind: "text", sender: from === "us" ? "agent" : "customer", direction: from === "us" ? "outgoing" : "inbound",
  text, message_time: at, quo_message_id: `${side}-${n}`, dialogue: [],
});

/** What the rules let through for one case. */
export function ruleSignals(c: RuleCase): Record<Signal, boolean> {
  const transcript = buildJobStartTranscript({
    job_id: c.job.job_id ?? "SYN-1", customer_name: c.job.customer_name ?? null, address: c.job.address ?? null, city: c.job.city,
    customer_phone: c.job.customer_phone ?? null, other_jobs: c.job.other_jobs ?? [], window_start: c.job.window_start ?? "2026-01-01T00:00:00Z",
    tech_details: c.tech_details ? message("details", c.tech_details, 0) : null,
    tech_messages: (c.tech ?? []).map((line, n) => message("tech", line, n)),
    customer_messages: (c.customer ?? []).map((line, n) => message("customer", line, n)),
  });
  return {
    completed: transcript.some((item) => techCompleted(item, transcript)),
    tech_contact: transcript.some(techConfirms),
    customer_contact: transcript.some((item) => item.from === "customer" && customerConfirms(item, transcript)),
    work_started: transcript.some(workStarted),
  };
}

const ratio = (a: number, b: number) => (b ? Math.round((a / b) * 1000) / 1000 : null);
export function evaluateRules(cases: RuleCase[]): RuleReport {
  const signals = Object.fromEntries((["completed", "tech_contact", "customer_contact", "work_started"] as Signal[])
    .map((signal) => [signal, { tp: 0, fp: 0, fn: 0, tn: 0, precision: null, recall: null }])) as Record<Signal, SignalScore>;
  const failures: RuleReport["failures"] = [];
  for (const c of cases) {
    const got = ruleSignals(c);
    for (const [signal, expected] of Object.entries(c.expect) as [Signal, boolean][]) {
      const score = signals[signal];
      if (expected && got[signal]) score.tp++;
      else if (!expected && got[signal]) score.fp++;
      else if (expected) score.fn++;
      else score.tn++;
      if (expected !== got[signal]) failures.push({ id: c.id, signal, expected, got: got[signal] });
    }
  }
  for (const score of Object.values(signals)) { score.precision = ratio(score.tp, score.tp + score.fp); score.recall = ratio(score.tp, score.tp + score.fn); }
  return { cases: cases.length, signals, failures };
}
