import { beforeEach, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ rpc: vi.fn() }));
vi.mock("@/integrations/supabase/client", () => ({ supabase: { rpc: state.rpc } }));
import { acceptJobStartSuggestion, fetchJobStartMonitor, jobStartSummary } from "@/lib/job-start-monitor";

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
