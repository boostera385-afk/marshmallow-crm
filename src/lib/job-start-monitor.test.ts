import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ rpc: vi.fn() }));
vi.mock("@/integrations/supabase/client", () => ({ supabase: { rpc: state.rpc } }));
import {
  acceptJobStartSuggestion, canRejectJobStart, configureJobStartMonitor, fetchAiStatusExplanation, fetchJobStartMonitor, fetchJobStartScorecard,
  jobStartAcceptTarget, jobStartSummary, rejectJobStartResult, saveJobStartApprovers,
} from "@/lib/job-start-monitor";

beforeEach(() => state.rpc.mockReset());

it("sends the lead and the revision being accepted", async () => {
  state.rpc.mockResolvedValue({ data: { saved: true }, error: null });
  await acceptJobStartSuggestion("16500000-0000-4000-8000-0000000000c1", 3);
  expect(state.rpc).toHaveBeenCalledWith("job_start_monitor", { p_input: { action: "accept", leadId: "16500000-0000-4000-8000-0000000000c1", generation: 3 } });
});

it("keeps the server's conflict message", async () => {
  state.rpc.mockResolvedValue({ data: null, error: { code: "PT409", message: "Job is no longer Scheduled. Refresh." } });
  await expect(acceptJobStartSuggestion("16500000-0000-4000-8000-0000000000c1", 1)).rejects.toThrow("Job is no longer Scheduled. Refresh.");
});

it("explains a missing migration instead of a raw error", async () => {
  state.rpc.mockResolvedValue({ data: null, error: { code: "PGRST202", message: "Could not find the function" } });
  await expect(fetchJobStartMonitor(0)).rejects.toThrow("not installed yet");
});

it("rejects an unexpected status payload", async () => {
  state.rpc.mockResolvedValue({ data: { mode: "automatic", rows: [] }, error: null });
  await expect(fetchJobStartMonitor(0)).rejects.toThrow();
});

it("summarises accepted and pending suggestions differently", () => {
  const result = { decision: "suggested" as const, score: 60, applied: false, customer_quote: "Yes he called" };
  expect(jobStartSummary({ status: "scheduled", status_source: null, result })).toBe("Only the customer confirmed (60%). Check and move it if right.");
  expect(jobStartSummary({ status: "job_in_progress", status_source: null, result: { ...result, accepted_by: "Sam" } })).toBe("Accepted by Sam. Job in Progress.");
  expect(jobStartSummary({ status: "scheduled", status_source: null, result: null })).toBe("Not checked yet.");
});

it("customer-only confirmation is described as the customer's, not both sides", () => {
  const result = { decision: "confirmed" as const, score: 100, applied: true, customer_quote: "Yes he came", tech_quote: null };
  expect(jobStartSummary({ status: "job_in_progress", status_source: "ai", result })).toBe("Customer confirmed. AI moved the job to Job in Progress.");
  expect(jobStartSummary({ status: "scheduled", status_source: null, result: { ...result, applied: false } }))
    .toBe("Customer confirmed. Trial: not moved — check and move it if right.");
  expect(jobStartSummary({ status: "job_in_progress", status_source: "ai", result: { ...result, tech_quote: "On my way" } }))
    .toBe("Technician and customer both confirmed. AI moved the job to Job in Progress.");
});

it("accepts from the pop-up without a revision (the server checks the current suggestion)", async () => {
  state.rpc.mockResolvedValue({ data: { saved: true }, error: null });
  await acceptJobStartSuggestion("16500000-0000-4000-8000-0000000000c1");
  expect(state.rpc).toHaveBeenCalledWith("job_start_monitor", { p_input: { action: "accept", leadId: "16500000-0000-4000-8000-0000000000c1" } });
});

it("reads a completed result and describes the AI move to Payment Pending", async () => {
  const row = { lead_id: "16500000-0000-4000-8000-0000000000e1", job_id: "SYN-E", status: "payment_pending", status_source: "ai", customer_name: "Jane",
    service_type: null, tech_name: null, scheduled_date: "2026-12-03", scheduled_time_start: null, eligible: false, state: "checked", generation: 1,
    checked_at: "2026-12-03T16:00:00Z", result: { decision: "completed", score: 100, applied: true, moved_to: "payment_pending", completed_quote: "Job done" } };
  state.rpc.mockResolvedValue({ data: { mode: "on", changed_at: "2026-12-09T00:00:00Z", cooldown_until: null, daily_checks: 1, daily_limit: 300,
    ingestion_paused: false, can_configure: false, total: 1, rows: [row] }, error: null });
  const parsed = await fetchJobStartMonitor(0);
  expect(parsed.rows[0].result).toMatchObject({ decision: "completed", completed_quote: "Job done", moved_to: "payment_pending" });
  expect(jobStartSummary(parsed.rows[0])).toBe("Technician said the job is completed. AI moved it to Payment Pending.");
  expect(jobStartSummary({ ...parsed.rows[0], status: "job_in_progress", status_source: null, result: { ...parsed.rows[0].result!, applied: false } }))
    .toBe("Technician said the job is completed. Trial: not moved — check it and move it to Payment Pending if right.");
});

describe("AI approvers (20261231002500)", () => {
  const base = { mode: "trial", changed_at: "2026-12-10T00:00:00Z", cooldown_until: null, daily_checks: 0, daily_limit: 300,
    ingestion_paused: false, can_configure: true, total: 0, rows: [] };
  const admin = "17200000-0000-4000-8000-000000000001";
  it("reads who approves and the Admin's choices", async () => {
    state.rpc.mockResolvedValue({ data: { ...base, can_approve: false, approvers_default: false, approvers: [{ id: admin, name: "Ibraheem" }],
      approver_options: [{ id: admin, name: "Ibraheem", role: "admin", selected: true }] }, error: null });
    const parsed = await fetchJobStartMonitor(0);
    expect(parsed).toMatchObject({ can_approve: false, approvers_default: false, approvers: [{ name: "Ibraheem" }] });
    expect(parsed.approver_options).toEqual([{ id: admin, name: "Ibraheem", role: "admin", selected: true }]);
  });
  it("before the migration (no approver fields) keeps the old rule: the caller may approve", async () => {
    state.rpc.mockResolvedValue({ data: base, error: null });
    expect(await fetchJobStartMonitor(0)).toMatchObject({ can_approve: true, approvers: [], approver_options: null });
  });
  it("saves the chosen approvers with the reason, and keeps the server's refusal", async () => {
    state.rpc.mockResolvedValue({ data: { saved: true }, error: null });
    await saveJobStartApprovers({ approverIds: [admin], reason: "manager request" });
    expect(state.rpc).toHaveBeenCalledWith("job_start_monitor", { p_input: { action: "approvers", approverIds: [admin], reason: "manager request" } });
    state.rpc.mockResolvedValue({ data: null, error: { code: "42501", message: "Admin only" } });
    await expect(saveJobStartApprovers({ approverIds: [], reason: "manager request" })).rejects.toThrow("Admin only");
  });
});

describe("fetchAiStatusExplanation", () => {
  const lead = "17000000-0000-4000-8000-0000000000a1";
  it("asks the server to explain this lead and returns the AI move", async () => {
    state.rpc.mockResolvedValue({ data: { lead_id: lead, job_id: "EX-A", status: "payment_pending", status_source: "ai",
      move: { at: "2026-12-09T12:00:00Z", by: "AI Payment Pending", status_from: "job_in_progress", status_to: "payment_pending", message: "m" },
      last_check: null }, error: null });
    const result = await fetchAiStatusExplanation(lead);
    expect(state.rpc).toHaveBeenCalledWith("job_start_monitor", { p_input: { action: "explain", leadId: lead } });
    expect(result.move?.status_to).toBe("payment_pending");
  });
  it("keeps the server's scope refusal", async () => {
    state.rpc.mockResolvedValue({ data: null, error: { code: "42501", message: "Job is not available in your scope" } });
    await expect(fetchAiStatusExplanation(lead)).rejects.toThrow("Job is not available in your scope");
  });
  it("rejects a payload of the wrong shape", async () => {
    state.rpc.mockResolvedValue({ data: { lead_id: lead, move: "yes" }, error: null });
    await expect(fetchAiStatusExplanation(lead)).rejects.toThrow();
  });
});

describe("Trial approvals (20261231002300)", () => {
  const job = (decision: string, status: string, extra: object = {}) => ({ status, eligible: true,
    result: { decision, score: 100, applied: false, ...extra } as never });
  it.each([
    ["suggested", "scheduled", "job_in_progress"], ["confirmed", "scheduled", "job_in_progress"],
    ["completed", "scheduled", "payment_pending"], ["completed", "job_in_progress", "payment_pending"],
    ["confirmed", "job_in_progress", null], ["completed", "payment_pending", null], ["completed", "paid", null],
    ["not_yet", "scheduled", null], ["blocked", "job_in_progress", null],
  ])("%s on a %s job -> %s", (decision, status, target) => {
    expect(jobStartAcceptTarget(job(decision, status))).toBe(target);
  });
  it("nothing to approve once applied, accepted or no longer eligible", () => {
    expect(jobStartAcceptTarget(job("completed", "job_in_progress", { applied: true }))).toBeNull();
    expect(jobStartAcceptTarget(job("completed", "job_in_progress", { accepted_by: "Sam" }))).toBeNull();
    expect(jobStartAcceptTarget({ ...job("completed", "job_in_progress"), eligible: false })).toBeNull();
  });
  it("sends the target the person approved so the server can refuse a stale one", async () => {
    state.rpc.mockResolvedValue({ data: { saved: true, status: "payment_pending" }, error: null });
    await acceptJobStartSuggestion("16500000-0000-4000-8000-0000000000c1", undefined, "payment_pending");
    expect(state.rpc).toHaveBeenCalledWith("job_start_monitor", { p_input: { action: "accept", leadId: "16500000-0000-4000-8000-0000000000c1", to: "payment_pending" } });
  });
});

// 20261231002800: check log, "AI is wrong", scorecard, automatic moves.
describe("trial review fixes", () => {
  const lead = "16500000-0000-4000-8000-0000000000c1";
  it("marks a result wrong with the revision and a trimmed note; an empty note is not sent", async () => {
    state.rpc.mockResolvedValue({ data: { saved: true }, error: null });
    await rejectJobStartResult(lead, { generation: 4, note: "  He never came  " });
    expect(state.rpc).toHaveBeenLastCalledWith("job_start_monitor", { p_input: { action: "reject", leadId: lead, generation: 4, note: "He never came" } });
    await rejectJobStartResult(lead, { note: "   " });
    expect(state.rpc).toHaveBeenLastCalledWith("job_start_monitor", { p_input: { action: "reject", leadId: lead } });
  });
  it("keeps the server's refusal", async () => {
    state.rpc.mockResolvedValue({ data: null, error: { code: "42501", message: "Only the AI approver can mark AI results wrong" } });
    await expect(rejectJobStartResult(lead)).rejects.toThrow("Only the AI approver can mark AI results wrong");
  });
  it("sends automatic moves only when given", async () => {
    state.rpc.mockResolvedValue({ data: { saved: true }, error: null });
    await configureJobStartMonitor({ mode: "on", reason: "Trial reviewed", expectedChangedAt: "2026-12-11T00:00:00Z", autoPaymentPending: false });
    expect(state.rpc).toHaveBeenLastCalledWith("job_start_monitor", { p_input: { action: "configure", mode: "on", reason: "Trial reviewed",
      expectedChangedAt: "2026-12-11T00:00:00Z", autoPaymentPending: false } });
  });
  it("reads the automatic moves, defaulting to the old meaning of On before the migration", async () => {
    const base = { mode: "on", changed_at: "x", cooldown_until: null, daily_checks: 0, daily_limit: 300, ingestion_paused: false, can_configure: true, total: 0, rows: [] };
    state.rpc.mockResolvedValue({ data: base, error: null });
    expect(await fetchJobStartMonitor(0)).toMatchObject({ auto_job_in_progress: true, auto_payment_pending: true });
    state.rpc.mockResolvedValue({ data: { ...base, auto_job_in_progress: true, auto_payment_pending: false }, error: null });
    expect(await fetchJobStartMonitor(0)).toMatchObject({ auto_payment_pending: false });
  });
  it("parses the scorecard and refuses a malformed one", async () => {
    const card = { days: 14, checks: 3, unavailable: 0, shared_quotes: 0, by_decision: [],
      gates: [{ rule: "payment_pending", judged: 0, right_n: 0, wrong: 0, missed: 0, recall: null, ready: false, needs: "x" }], review: [] };
    state.rpc.mockResolvedValue({ data: card, error: null });
    expect(await fetchJobStartScorecard(30)).toEqual(card);
    expect(state.rpc).toHaveBeenLastCalledWith("job_start_monitor", { p_input: { action: "scorecard", days: 30 } });
    state.rpc.mockResolvedValue({ data: { ...card, checks: "3" }, error: null });
    await expect(fetchJobStartScorecard()).rejects.toThrow();
  });
  it("a result marked wrong can be neither accepted nor marked again", () => {
    const result = { decision: "completed" as const, score: 100, applied: false, completed_quote: "Job done", rejected_by: "Ibraheem" };
    expect(jobStartAcceptTarget({ status: "scheduled", eligible: true, result })).toBeNull();
    expect(canRejectJobStart({ result })).toBe(false);
    expect(canRejectJobStart({ result: { ...result, rejected_by: null } })).toBe(true);
    expect(canRejectJobStart({ result: { ...result, rejected_by: null, accepted_by: "Sam" } })).toBe(false);
    expect(canRejectJobStart({ result: { decision: "not_yet", score: 0, applied: false } })).toBe(false);
  });
  it("describes a completion after a problem and one waiting for approval in mode On", () => {
    const result = { decision: "completed" as const, score: 100, applied: false, completed_quote: "Job done" };
    expect(jobStartSummary({ status: "job_in_progress", status_source: null, result: { ...result, after_problem: true } }))
      .toBe("Technician said the job is completed after a problem was reported. Not moved — check both and move it to Payment Pending if right.");
    expect(jobStartSummary({ status: "scheduled", status_source: null, result: { ...result, mode: "on" } }))
      .toBe("Technician said the job is completed. Waiting for approval — check it and move it to Payment Pending if right.");
  });
});
