import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import JobStartMonitorPanel from "./JobStartMonitorPanel";

const state = vi.hoisted(() => ({ role: "processor", fetch: vi.fn(), configure: vi.fn(), accept: vi.fn(), retry: vi.fn(), approvers: vi.fn(), success: vi.fn(), error: vi.fn() }));
vi.mock("@/contexts/AuthContext", () => ({ useAuth: () => ({ role: state.role, user: { id: "synthetic" } }) }));
vi.mock("@/lib/job-start-monitor", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/job-start-monitor")>()),
  fetchJobStartMonitor: state.fetch, configureJobStartMonitor: state.configure,
  acceptJobStartSuggestion: state.accept, retryJobStartCheck: state.retry, saveJobStartApprovers: state.approvers,
}));
vi.mock("sonner", () => ({ toast: { success: state.success, error: state.error } }));

const base = { status_source: null, customer_name: "Jane Sample", service_type: "AC Repair", tech_name: "Sam", scheduled_date: "2026-12-03",
  scheduled_time_start: "10:00:00", eligible: true, state: "checked", generation: 2, checked_at: "2026-12-03T16:00:00Z" };
const suggested = { ...base, lead_id: "16500000-0000-4000-8000-0000000000c1", job_id: "SYN-C", status: "scheduled",
  result: { decision: "suggested", score: 60, applied: false, reason: "Tech says he talked to her.", tech_quote: "Talked to Jane, heading there", customer_quote: null, block_quote: null, block_side: null } };
const moved = { ...base, lead_id: "16500000-0000-4000-8000-0000000000a1", job_id: "SYN-A", status: "job_in_progress", status_source: "ai",
  result: { decision: "confirmed", score: 100, applied: true, reason: "Both confirmed.", tech_quote: "On my way", customer_quote: "Yes he called", block_quote: null, block_side: null } };
const blocked = { ...base, lead_id: "16500000-0000-4000-8000-0000000000d1", job_id: "SYN-D", status: "scheduled",
  result: { decision: "blocked", score: 0, applied: false, reason: "No-show.", tech_quote: null, customer_quote: null, block_quote: "He never showed up", block_side: "customer" } };
const status = { mode: "on", changed_at: "2026-12-04T00:00:00Z", cooldown_until: null, daily_checks: 3, daily_limit: 300, ingestion_paused: false,
  can_configure: false, total: 3, rows: [suggested, moved, blocked],
  can_approve: true, approvers: [{ id: "17200000-0000-4000-8000-000000000001", name: "Ibraheem" }], approvers_default: true, approver_options: null };

function mount() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const invalidate = vi.spyOn(client, "invalidateQueries");
  const view = render(<QueryClientProvider client={client}><MemoryRouter><JobStartMonitorPanel /></MemoryRouter></QueryClientProvider>);
  return { ...view, client, invalidate };
}
function expand() { const details = screen.getByText("AI Job in Progress").closest("details")!; details.open = true; fireEvent(details, new Event("toggle")); }
beforeEach(() => {
  state.role = "processor";
  state.fetch.mockReset().mockResolvedValue(status);
  for (const fn of [state.configure, state.accept, state.retry, state.approvers]) fn.mockReset().mockResolvedValue({ saved: true });
  state.success.mockReset(); state.error.mockReset();
});
afterEach(cleanup);

it.each(["customer_service", "cs_admin", "opr"])("is hidden from %s (technician chats are Admin/Processor only)", (role) => {
  state.role = role;
  const { container } = mount();
  expect(container).toBeEmptyDOMElement();
  expect(state.fetch).not.toHaveBeenCalled();
});

it("reads nothing until expanded, then shows each outcome with the people's own words", async () => {
  mount();
  expect(state.fetch).not.toHaveBeenCalled();
  expand();
  expect(await screen.findByText("Only the technician confirmed (60%). Check and move it if right.")).toBeInTheDocument();
  expect(screen.getByText("Technician and customer both confirmed. AI moved the job to Job in Progress.")).toBeInTheDocument();
  expect(screen.getByText("Customer reported a problem. Nothing was changed.")).toBeInTheDocument();
  expect(screen.getByText("“Talked to Jane, heading there”")).toBeInTheDocument();
  expect(screen.getByText("“He never showed up”")).toBeInTheDocument();
  expect(screen.getByLabelText(/Set by AI: the customer confirmed/)).toHaveTextContent("AI");
  // The AI's own note is labelled as such, never shown as the result.
  expect(screen.getByText("Score 60% · AI note: Tech says he talked to her.")).toBeInTheDocument();
  // Only the suggestion can be accepted; a blocked or already moved job cannot.
  expect(screen.getAllByRole("button", { name: "Move to Job in Progress" })).toHaveLength(1);
  // Processor has no mode control.
  expect(screen.queryByLabelText("Mode")).not.toBeInTheDocument();
});

it("accepts a suggestion with the revision shown, then refreshes the board and leads", async () => {
  const { invalidate } = mount(); expand();
  fireEvent.click(await screen.findByRole("button", { name: "Move to Job in Progress" }));
  await waitFor(() => expect(state.accept).toHaveBeenCalledWith(suggested.lead_id, 2, "job_in_progress"));
  expect(state.success).toHaveBeenCalledWith("SYN-C moved to Job in Progress");
  expect(invalidate).toHaveBeenCalledWith({ queryKey: ["job-start-monitor"] });
  expect(invalidate).toHaveBeenCalledWith({ queryKey: ["leads"] });
});

it("reports a refused accept (suggestion changed) and refreshes instead of claiming success", async () => {
  state.accept.mockRejectedValue(new Error("The AI suggestion changed. Refresh and review it."));
  const { invalidate } = mount(); expand();
  fireEvent.click(await screen.findByRole("button", { name: "Move to Job in Progress" }));
  await waitFor(() => expect(state.error).toHaveBeenCalledWith("The AI suggestion changed. Refresh and review it."));
  expect(state.success).not.toHaveBeenCalled();
  expect(invalidate).toHaveBeenCalledWith({ queryKey: ["job-start-monitor"] });
});

it("ignores a second click while the first accept is saving", async () => {
  let release: (value: { saved: true }) => void = () => undefined;
  state.accept.mockReturnValue(new Promise((resolve) => { release = resolve; }));
  mount(); expand();
  const button = await screen.findByRole("button", { name: "Move to Job in Progress" });
  fireEvent.click(button); fireEvent.click(button);
  expect(state.accept).toHaveBeenCalledTimes(1);
  release({ saved: true });
  await waitFor(() => expect(state.success).toHaveBeenCalled());
});

it("shows the backend error with a retry when the check is not installed", async () => {
  state.fetch.mockRejectedValue(new Error("AI Job in Progress is not installed yet. Ask Admin to apply the migration."));
  mount(); expand();
  expect(await screen.findByRole("alert")).toHaveTextContent("not installed yet");
  expect(screen.getByRole("button", { name: "Retry" })).toBeInTheDocument();
});

it("lets Admin turn it off only with a reason and the revision being viewed", async () => {
  state.role = "admin";
  state.fetch.mockResolvedValue({ ...status, can_configure: true });
  mount(); expand();
  fireEvent.change(await screen.findByLabelText("Mode"), { target: { value: "off" } });
  expect(screen.getByRole("button", { name: "Save setting" })).toBeDisabled();
  fireEvent.change(screen.getByLabelText("Reason for the change"), { target: { value: "Pausing during holiday" } });
  fireEvent.click(screen.getByRole("button", { name: "Save setting" }));
  await waitFor(() => expect(state.configure).toHaveBeenCalledWith({ mode: "off", reason: "Pausing during holiday", expectedChangedAt: status.changed_at }));
});

it("in Trial, a both-confirmed job is not moved and a person can move it", async () => {
  const trial = { ...moved, status: "scheduled", status_source: null, result: { ...moved.result, applied: false, mode: "trial" } };
  state.fetch.mockResolvedValue({ ...status, mode: "trial", rows: [trial], total: 1 });
  mount(); expand();
  expect(await screen.findByText("Technician and customer both confirmed. Trial: not moved — check and move it if right.")).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Move to Job in Progress" }));
  await waitFor(() => expect(state.accept).toHaveBeenCalledWith(moved.lead_id, 2, "job_in_progress"));
});

it("in Trial, a customer-only confirmation is shown as the customer's and a person can move it", async () => {
  const trial = { ...moved, status: "scheduled", status_source: null, result: { ...moved.result, tech_quote: null, applied: false, mode: "trial" } };
  state.fetch.mockResolvedValue({ ...status, mode: "trial", rows: [trial], total: 1 });
  mount(); expand();
  expect(await screen.findByText("Customer confirmed. Trial: not moved — check and move it if right.")).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Move to Job in Progress" }));
  await waitFor(() => expect(state.accept).toHaveBeenCalledWith(moved.lead_id, 2, "job_in_progress"));
});

it("shows a job the AI moved to Payment Pending with the technician's words, and nothing to accept", async () => {
  const paid = { ...base, lead_id: "16500000-0000-4000-8000-0000000000e1", job_id: "SYN-E", status: "payment_pending", status_source: "ai",
    result: { decision: "completed", score: 100, applied: true, moved_to: "payment_pending", reason: "Tech says done.", tech_quote: null, customer_quote: null,
      completed_quote: "Jane job done", block_quote: null, block_side: null } };
  const inProgress = { ...base, lead_id: "16500000-0000-4000-8000-0000000000f1", job_id: "SYN-F", status: "job_in_progress",
    result: { decision: "not_yet", score: 0, applied: false, reason: "Still working.", tech_quote: null, customer_quote: null, block_quote: null, block_side: null } };
  state.fetch.mockResolvedValue({ ...status, rows: [paid, inProgress], total: 2 });
  mount(); expand();
  expect(await screen.findByText("Technician said the job is completed. AI moved it to Payment Pending.")).toBeInTheDocument();
  expect(screen.getByText("“Jane job done”")).toBeInTheDocument();
  expect(screen.getByRole("button", { name: /Set by AI: the technician said the job is completed/ })).toBeInTheDocument();
  expect(screen.getByText("In progress. The technician has not said the job is completed yet.")).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Move to Job in Progress" })).toBeNull();
  // A Job in Progress job can be checked again for completion; a Payment Pending one cannot.
  expect(screen.getAllByRole("button", { name: "Check again" })).toHaveLength(1);
  fireEvent.click(screen.getByRole("button", { name: "Check again" }));
  await waitFor(() => expect(state.retry).toHaveBeenCalledWith(inProgress.lead_id));
});

it("Trial: a technician-says-completed result is approved to Payment Pending from the panel", async () => {
  const completed = { ...base, lead_id: "16500000-0000-4000-8000-0000000000e2", job_id: "SYN-G", status: "job_in_progress",
    result: { decision: "completed", score: 100, applied: false, reason: "Tech says done.", tech_quote: null, customer_quote: null,
      completed_quote: "Jane job done", block_quote: null, block_side: null, mode: "trial" } };
  const accepted = { ...completed, lead_id: "16500000-0000-4000-8000-0000000000e3", job_id: "SYN-H",
    result: { ...completed.result, accepted_by: "Synthetic Processor" } };
  state.fetch.mockResolvedValue({ ...status, mode: "trial", rows: [completed, accepted], total: 2 });
  mount(); expand();
  expect(await screen.findByText("Technician said the job is completed. Trial: not moved — check it and move it to Payment Pending if right.")).toBeInTheDocument();
  expect(screen.getByText("Accepted by Synthetic Processor. Payment Pending.")).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Move to Job in Progress" })).toBeNull();
  // Only the result not yet accepted can be approved.
  expect(screen.getAllByRole("button", { name: "Move to Payment Pending" })).toHaveLength(1);
  fireEvent.click(screen.getByRole("button", { name: "Move to Payment Pending" }));
  await waitFor(() => expect(state.accept).toHaveBeenCalledWith(completed.lead_id, 2, "payment_pending"));
  expect(state.success).toHaveBeenCalledWith("SYN-G moved to Payment Pending");
});

describe("AI approvers (manager request 2026-12-10)", () => {
  const ibraheem = "17200000-0000-4000-8000-000000000001";
  const kashif = "17200000-0000-4000-8000-000000000002";
  const jawad = "17200000-0000-4000-8000-000000000003";
  const options = [
    { id: ibraheem, name: "Ibraheem", role: "admin", selected: false },
    { id: kashif, name: "Kashif Testing", role: "admin", selected: false },
    { id: jawad, name: "Jawad Processor", role: "processor", selected: false },
  ];

  it("a Processor who is not an approver sees who approves, and cannot move a job from an AI suggestion", async () => {
    state.fetch.mockResolvedValue({ ...status, can_approve: false });
    mount(); expand();
    expect(await screen.findByText("Only the technician confirmed (60%). Check and move it if right.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^Move to/ })).not.toBeInTheDocument();
    expect(screen.getByText("Waiting for the AI approver (Ibraheem) to move it to Job in Progress.")).toBeInTheDocument();
    expect(screen.getByText(/AI approvals:/)).toHaveTextContent("AI approvals: Ibraheem (all Admins).");
    // Retry is not an approval: it stays available.
    expect(screen.getAllByRole("button", { name: "Check again" }).length).toBeGreaterThan(0);
    expect(screen.queryByRole("group", { name: "AI approvers" })).not.toBeInTheDocument();
    expect(state.accept).not.toHaveBeenCalled();
  });

  it("Admin chooses the approvers with a reason; nothing is sent without a change and a reason", async () => {
    state.role = "admin";
    state.fetch.mockResolvedValue({ ...status, can_configure: true, approver_options: options });
    const { invalidate } = mount(); expand();
    const group = await screen.findByRole("group", { name: "AI approvers" });
    expect(group).toHaveTextContent("Jawad Processor");
    const save = screen.getByRole("button", { name: "Save approvers" });
    expect(save).toBeDisabled();
    fireEvent.click(screen.getByRole("checkbox", { name: /Ibraheem/ }));
    fireEvent.click(screen.getByRole("checkbox", { name: /Kashif Testing/ }));
    expect(save).toBeDisabled();
    fireEvent.change(screen.getByLabelText("Reason for the approver change"), { target: { value: "Trial: approvals by the manager only" } });
    fireEvent.click(save);
    await waitFor(() => expect(state.approvers).toHaveBeenCalledWith({ approverIds: [ibraheem, kashif], reason: "Trial: approvals by the manager only" }));
    expect(state.success).toHaveBeenCalledWith("AI approvers saved");
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ["job-start-monitor"] });
  });

  it("Admin sees the server's refusal and the choice is kept for another try", async () => {
    state.role = "admin";
    state.approvers.mockRejectedValue(new Error("Only Admins and Processors can approve AI suggestions"));
    state.fetch.mockResolvedValue({ ...status, can_configure: true, approver_options: options });
    mount(); expand();
    fireEvent.click(await screen.findByRole("checkbox", { name: /Jawad Processor/ }));
    fireEvent.change(screen.getByLabelText("Reason for the approver change"), { target: { value: "Backup approver for nights" } });
    fireEvent.click(screen.getByRole("button", { name: "Save approvers" }));
    await waitFor(() => expect(state.error).toHaveBeenCalledWith("Only Admins and Processors can approve AI suggestions"));
    expect(state.success).not.toHaveBeenCalled();
    expect(screen.getByRole("checkbox", { name: /Jawad Processor/ })).toBeChecked();
  });
});
