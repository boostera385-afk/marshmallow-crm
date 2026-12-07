import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import AiTrainingPanel from "./AiTrainingPanel";

const state = vi.hoisted(() => ({ role: "admin", fetch: vi.fn(), configure: vi.fn(), backfill: vi.fn(), exam: vi.fn(), success: vi.fn(), error: vi.fn() }));
vi.mock("@/contexts/AuthContext", () => ({ useAuth: () => ({ role: state.role, user: { id: "synthetic" } }) }));
vi.mock("@/lib/ai-training", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/ai-training")>()),
  fetchAiTraining: state.fetch, setAiTrainingRecording: state.configure, backfillAiTraining: state.backfill, freezeAiExam: state.exam,
}));
vi.mock("sonner", () => ({ toast: { success: state.success, error: state.error } }));

const status = {
  recording: true, installed_at: "2026-12-07T00:00:00Z", changed_at: "2026-12-07T00:00:00Z", exam_size: 4, active_prompts: 0,
  totals: [
    { kind: "status", source: "human", origin: "live", total: 5, last_30_days: 5, reverted: 1 },
    { kind: "status", source: "human", origin: "history", total: 100, last_30_days: 40, reverted: 3 },
    { kind: "tag", source: "human", origin: "live", total: 7, last_30_days: 7, reverted: 0 },
    { kind: "tag", source: "ai", origin: "live", total: 2, last_30_days: 2, reverted: 0 },
  ],
  top: [{ kind: "tag", from_value: null, to_value: "follow_up", total: 7, reverted: 0 }],
  shadow: [{ kind: "status", from_value: "pending_to_send", to_value: "quote_updated", total: 40, match: 30, mismatch: 0, pending: 5, no_human_change: 5, avg_minutes_earlier: 42 }],
};

function mount() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={client}><AiTrainingPanel /></QueryClientProvider>);
}
function expand() { const details = screen.getByText("AI training").closest("details")!; details.open = true; fireEvent(details, new Event("toggle")); }
beforeEach(() => {
  state.role = "admin";
  state.fetch.mockReset().mockResolvedValue(status);
  state.configure.mockReset().mockResolvedValue({ saved: true });
  state.backfill.mockReset().mockResolvedValue({ saved: true, added: 12 });
  state.exam.mockReset().mockResolvedValue({ saved: true, added: 3 });
  state.success.mockReset(); state.error.mockReset();
});
afterEach(cleanup);

it.each(["processor", "customer_service", "cs_admin", "opr"])("is hidden from %s (training data spans every lead)", (role) => {
  state.role = role;
  const { container } = mount();
  expect(container).toBeEmptyDOMElement();
  expect(state.fetch).not.toHaveBeenCalled();
});

it("reads nothing until expanded, then shows people's decisions and the scorecard", async () => {
  mount();
  expect(state.fetch).not.toHaveBeenCalled();
  expand();
  expect(await screen.findByText(/Status changes by people/)).toHaveTextContent("105");
  expect(screen.getByText(/Tag changes by people/)).toHaveTextContent("7");
  expect(screen.getByText(/Undone within 48h/)).toHaveTextContent("4");
  expect(screen.getByText("Tag: none → follow up · 7")).toBeInTheDocument();
  expect(screen.getByText(/agreed 30, disagreed 0 \(100%\).*ready to propose for Trial/)).toBeInTheDocument();
});

it("stops recording only with a reason, then refreshes", async () => {
  mount(); expand();
  const stop = await screen.findByRole("button", { name: "Stop recording" });
  expect(stop).toBeDisabled();
  fireEvent.change(screen.getByLabelText("Reason to stop recording"), { target: { value: "Pausing for the holiday" } });
  fireEvent.click(stop);
  await waitFor(() => expect(state.configure).toHaveBeenCalledWith({ recording: false, reason: "Pausing for the holiday", expectedChangedAt: status.changed_at }));
  expect(state.success).toHaveBeenCalledWith("Recording stopped");
  await waitFor(() => expect(state.fetch).toHaveBeenCalledTimes(2));
});

it("adds past history once per click and reports a server refusal", async () => {
  mount(); expand();
  const button = await screen.findByRole("button", { name: "Add past status history" });
  fireEvent.click(button); fireEvent.click(button);
  await waitFor(() => expect(state.success).toHaveBeenCalledWith("Added 12 past status changes"));
  expect(state.backfill).toHaveBeenCalledTimes(1);
  state.exam.mockRejectedValue(new Error("Only Admin can open AI training"));
  fireEvent.click(screen.getByRole("button", { name: "Freeze exam examples" }));
  await waitFor(() => expect(state.error).toHaveBeenCalledWith("Only Admin can open AI training"));
});

it("shows the backend error with a retry", async () => {
  state.fetch.mockRejectedValue(new Error("AI training is not installed yet. Ask Admin to apply the migration."));
  mount(); expand();
  expect(await screen.findByRole("alert")).toHaveTextContent("not installed yet");
  expect(screen.getByRole("button", { name: "Retry" })).toBeInTheDocument();
});
