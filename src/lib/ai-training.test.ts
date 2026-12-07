import { beforeEach, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ rpc: vi.fn() }));
vi.mock("@/integrations/supabase/client", () => ({ supabase: { rpc: state.rpc } }));
import { backfillAiTraining, fetchAiTraining, readyForTrial, setAiTrainingRecording, shadowAccuracy, transitionLabel } from "@/lib/ai-training";

beforeEach(() => state.rpc.mockReset());

it("sends the recording switch with the reason and the revision being viewed", async () => {
  state.rpc.mockResolvedValue({ data: { saved: true }, error: null });
  await setAiTrainingRecording({ recording: false, reason: "Pausing for the holiday", expectedChangedAt: "2026-12-07T00:00:00Z" });
  expect(state.rpc).toHaveBeenCalledWith("ai_training_monitor", { p_input: { action: "configure", recording: false, reason: "Pausing for the holiday", expectedChangedAt: "2026-12-07T00:00:00Z" } });
});

it("explains a missing migration and keeps the server's own message", async () => {
  state.rpc.mockResolvedValue({ data: null, error: { code: "PGRST202", message: "Could not find the function" } });
  await expect(fetchAiTraining()).rejects.toThrow("not installed yet");
  state.rpc.mockResolvedValue({ data: null, error: { code: "42501", message: "Only Admin can open AI training" } });
  await expect(fetchAiTraining()).rejects.toThrow("Only Admin can open AI training");
});

it("rejects an unexpected payload instead of showing wrong numbers", async () => {
  state.rpc.mockResolvedValue({ data: { saved: true }, error: null });
  await expect(backfillAiTraining()).rejects.toThrow();
  state.rpc.mockResolvedValue({ data: { recording: "yes" }, error: null });
  await expect(fetchAiTraining()).rejects.toThrow();
});

it("scores rules and gates Trial on 30 agreements with none wrong", () => {
  expect(shadowAccuracy({ match: 0, mismatch: 0 })).toBeNull();
  expect(shadowAccuracy({ match: 9, mismatch: 1 })).toBe(90);
  expect(readyForTrial({ match: 29, mismatch: 0 })).toBe(false);
  expect(readyForTrial({ match: 30, mismatch: 0 })).toBe(true);
  expect(readyForTrial({ match: 100, mismatch: 1 })).toBe(false);
  expect(transitionLabel(null, "follow_up")).toBe("none → follow up");
});
