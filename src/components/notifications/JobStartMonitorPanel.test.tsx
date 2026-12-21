import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import JobStartMonitorPanel from "./JobStartMonitorPanel";

const state = vi.hoisted(() => ({ role: "processor", fetch: vi.fn(), configure: vi.fn(), accept: vi.fn(), retry: vi.fn(), approvers: vi.fn(), reject: vi.fn(), audit: vi.fn(), scorecard: vi.fn(), success: vi.fn(), error: vi.fn() }));
vi.mock("@/contexts/AuthContext", () => ({ useAuth: () => ({ role: state.role, user: { id: "synthetic" } }) }));
vi.mock("@/lib/job-start-monitor", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/job-start-monitor")>()),
  fetchJobStartMonitor: state.fetch, configureJobStartMonitor: state.configure,
  acceptJobStartSuggestion: state.accept, retryJobStartCheck: state.retry, saveJobStartApprovers: state.approvers,
  rejectJobStartResult: state.reject, fetchJobStartScorecard: state.scorecard, auditJobStartResult: state.audit,
}));
vi.mock("sonner", () => ({ toast: { success: state.success, error: state.error } }));

const base = { status_source: null, customer_name: "Jane Sample", service_type: "AC Repair", tech_name: "Sam", scheduled_date: "2026-12-03",
  scheduled_time_start: "10:00:00", eligible: true, state: "checked", generation: 2, checked_at: "2026-12-03T16:00:00Z" };
const review_token = "16500000-0000-4000-8000-0000000000ff";
const suggested = { ...base, lead_id: "16500000-0000-4000-8000-0000000000c1", job_id: "SYN-C", status: "scheduled",
  result: { review_token, decision: "suggested", score: 60, applied: false, reason: "Tech says he talked to her.", tech_quote: "Talked to Jane, heading there", customer_quote: null, block_quote: null, block_side: null } };
const moved = { ...base, lead_id: "16500000-0000-4000-8000-0000000000a1", job_id: "SYN-A", status: "tech_conversate_cx", status_source: "ai",
  result: { review_token, decision: "conversation", score: 100, applied: true, moved_to: "tech_conversate_cx", reason: "Both confirmed.", tech_quote: "Talked to Jane", customer_quote: "Yes he called", block_quote: null, block_side: null } };
const blocked = { ...base, lead_id: "16500000-0000-4000-8000-0000000000d1", job_id: "SYN-D", status: "scheduled",
  result: { review_token, decision: "blocked", score: 0, applied: false, reason: "No-show.", tech_quote: null, customer_quote: null, block_quote: "He never showed up", block_side: "customer" } };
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
  for (const fn of [state.configure, state.accept, state.retry, state.approvers, state.reject, state.audit]) fn.mockReset().mockResolvedValue({ saved: true });
  state.scorecard.mockReset();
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
  expect(await screen.findByText("Only the technician said they talked (60%). Check and move it to Tech Conversate Cx if right.")).toBeInTheDocument();
  expect(screen.getByText("Technician and customer both said they talked. AI moved it to Tech Conversate Cx.")).toBeInTheDocument();
  expect(screen.getByText("Customer reported a problem. Nothing was changed.")).toBeInTheDocument();
  expect(screen.getByText("“Talked to Jane, heading there”")).toBeInTheDocument();
  expect(screen.getByText("“He never showed up”")).toBeInTheDocument();
  expect(screen.getByLabelText(/Set by AI: the technician and the customer both said they talked/)).toHaveTextContent("AI");
  // The shown reason agrees with the result (20261231002800).
  expect(screen.getByText("Rule score 60% · Tech says he talked to her.")).toBeInTheDocument();
  // Only the suggestion can be accepted; a blocked or already moved job cannot.
  expect(screen.getAllByRole("button", { name: "Move to Tech Conversate Cx" })).toHaveLength(1);
  // Processor has no mode control.
  expect(screen.queryByLabelText("Mode")).not.toBeInTheDocument();
});

it("accepts a suggestion with the revision shown, then refreshes the board and leads", async () => {
  const { invalidate } = mount(); expand();
  fireEvent.click(await screen.findByRole("button", { name: "Move to Tech Conversate Cx" }));
  await waitFor(() => expect(state.accept).toHaveBeenCalledWith(suggested.lead_id, 2, "tech_conversate_cx", review_token));
  expect(state.success).toHaveBeenCalledWith("SYN-C moved to Tech Conversate Cx");
  expect(invalidate).toHaveBeenCalledWith({ queryKey: ["job-start-monitor"] });
  expect(invalidate).toHaveBeenCalledWith({ queryKey: ["leads"] });
});

it("saves an Admin's independent review against the displayed check without accepting a move", async () => {
  state.role = "admin";
  state.fetch.mockResolvedValue({ ...status, rows: [suggested] });
  mount(); expand();
  const details = (await screen.findByText("Review AI accuracy")).closest("details")!;
  details.open = true;
  fireEvent.change(screen.getByLabelText("Verdict"), { target: { value: "wrong" } });
  fireEvent.change(screen.getByLabelText("Evidence note"), { target: { value: "Only a dispatch reaction was present" } });
  fireEvent.click(screen.getByRole("button", { name: "Save independent review" }));
  await waitFor(() => expect(state.audit).toHaveBeenCalledWith({
    leadId: suggested.lead_id, reviewToken: review_token, verdict: "wrong", auditTarget: "tech_conversate_cx", note: "Only a dispatch reaction was present",
  }));
  expect(state.accept).not.toHaveBeenCalled();
  expect(await screen.findByText("Independent review saved.")).toBeInTheDocument();
});

it("reports a refused accept (suggestion changed) and refreshes instead of claiming success", async () => {
  state.accept.mockRejectedValue(new Error("The AI suggestion changed. Refresh and review it."));
  const { invalidate } = mount(); expand();
  fireEvent.click(await screen.findByRole("button", { name: "Move to Tech Conversate Cx" }));
  await waitFor(() => expect(state.error).toHaveBeenCalledWith("The AI suggestion changed. Refresh and review it."));
  expect(state.success).not.toHaveBeenCalled();
  expect(invalidate).toHaveBeenCalledWith({ queryKey: ["job-start-monitor"] });
});

it("ignores a second click while the first accept is saving", async () => {
  let release: (value: { saved: true }) => void = () => undefined;
  state.accept.mockReturnValue(new Promise((resolve) => { release = resolve; }));
  mount(); expand();
  const button = await screen.findByRole("button", { name: "Move to Tech Conversate Cx" });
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

it("in Trial, a both-sides-talked job is not moved and a person can move it to Tech Conversate Cx", async () => {
  const trial = { ...moved, status: "scheduled", status_source: null, result: { ...moved.result, applied: false, moved_to: null, mode: "trial" } };
  state.fetch.mockResolvedValue({ ...status, mode: "trial", rows: [trial], total: 1 });
  mount(); expand();
  expect(await screen.findByText("Technician and customer both said they talked. Trial: not moved — move it to Tech Conversate Cx if right.")).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Move to Job in Progress" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Move to Tech Conversate Cx" }));
  await waitFor(() => expect(state.accept).toHaveBeenCalledWith(moved.lead_id, 2, "tech_conversate_cx", review_token));
});

it("a suggestion from the old rules must be checked again before it can move the job", async () => {
  const old = { ...moved, status: "scheduled", status_source: null, result: { ...moved.result, review_token: null, decision: "confirmed", tech_quote: null, applied: false, moved_to: null, mode: "trial" } };
  state.fetch.mockResolvedValue({ ...status, mode: "trial", rows: [old], total: 1 });
  mount(); expand();
  expect(await screen.findByText("Customer confirmed contact (old rule). Check and move it to Tech Conversate Cx if right.")).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Move to Tech Conversate Cx" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Check again" }));
  await waitFor(() => expect(state.retry).toHaveBeenCalledWith(moved.lead_id));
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
    result: { review_token, decision: "completed", score: 100, applied: false, reason: "Tech says done.", tech_quote: null, customer_quote: null,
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
  await waitFor(() => expect(state.accept).toHaveBeenCalledWith(completed.lead_id, 2, "payment_pending", review_token));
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
    expect(await screen.findByText("Only the technician said they talked (60%). Check and move it to Tech Conversate Cx if right.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^Move to/ })).not.toBeInTheDocument();
    expect(screen.getByText("Waiting for the AI approver (Ibraheem) to move it to Tech Conversate Cx.")).toBeInTheDocument();
    expect(screen.getByText(/AI approvals:/)).toHaveTextContent("AI approvals: Ibraheem (all Admins and the Processors switched on).");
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
    // 20261231002900: Admins are ticked; each Processor has an on/off switch.
    expect(screen.getByRole("switch", { name: "AI pop-ups for Jawad Processor" })).not.toBeChecked();
    expect(screen.queryByRole("checkbox", { name: /Jawad Processor/ })).toBeNull();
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

  it("Admin switches one Processor on and another off; only the switched-on Processors are sent with the Admins", async () => {
    state.role = "admin";
    const sara = "17200000-0000-4000-8000-000000000004";
    state.fetch.mockResolvedValue({ ...status, can_configure: true, approver_options: [
      { id: ibraheem, name: "Ibraheem", role: "admin", selected: true },
      { id: kashif, name: "Kashif Testing", role: "admin", selected: false },
      { id: jawad, name: "Jawad Processor", role: "processor", selected: true },
      { id: sara, name: "Sara Processor", role: "processor", selected: false }] });
    mount(); expand();
    const jawadSwitch = await screen.findByRole("switch", { name: "AI pop-ups for Jawad Processor" });
    expect(jawadSwitch).toBeChecked();
    expect(within(screen.getByRole("group", { name: "Processor approvers" })).getAllByRole("switch")).toHaveLength(2);
    expect(within(screen.getByRole("group", { name: "Admin approvers" })).getAllByRole("checkbox")).toHaveLength(2);
    fireEvent.click(jawadSwitch);
    fireEvent.click(screen.getByRole("switch", { name: "AI pop-ups for Sara Processor" }));
    expect(jawadSwitch).not.toBeChecked();
    expect(screen.getByRole("switch", { name: "AI pop-ups for Sara Processor" })).toBeChecked();
    fireEvent.change(screen.getByLabelText("Reason for the approver change"), { target: { value: "Sara covers AI approvals this week" } });
    fireEvent.click(screen.getByRole("button", { name: "Save approvers" }));
    await waitFor(() => expect(state.approvers).toHaveBeenCalledWith({ approverIds: [ibraheem, sara], reason: "Sara covers AI approvals this week" }));
  });

  it("Admin sees the server's refusal and the choice is kept for another try", async () => {
    state.role = "admin";
    state.approvers.mockRejectedValue(new Error("Only Admins and Processors can approve AI suggestions"));
    state.fetch.mockResolvedValue({ ...status, can_configure: true, approver_options: options });
    mount(); expand();
    fireEvent.click(await screen.findByRole("checkbox", { name: /Kashif Testing/ }));
    fireEvent.change(screen.getByLabelText("Reason for the approver change"), { target: { value: "Backup approver for nights" } });
    fireEvent.click(screen.getByRole("button", { name: "Save approvers" }));
    await waitFor(() => expect(state.error).toHaveBeenCalledWith("Only Admins and Processors can approve AI suggestions"));
    expect(state.approvers).toHaveBeenCalledWith({ approverIds: [kashif], reason: "Backup approver for nights" });
    expect(state.success).not.toHaveBeenCalled();
    expect(screen.getByRole("checkbox", { name: /Kashif Testing/ })).toBeChecked();
  });
});

// Trial review 2026-12-11 (20261231002800): measuring the AI and cutting noise.
describe("check log, AI is wrong and the scorecard", () => {
  it("shows the verified reason without contradictory free-text model commentary", async () => {
    state.fetch.mockResolvedValue({ ...status, rows: [{ ...suggested, result: { ...suggested.result,
      reason: "Not counted: the customer's words did not clearly show contact about this job.", ai_note: "Both confirmed." } }] });
    mount(); expand();
    expect(await screen.findByText("Rule score 60% · Not counted: the customer's words did not clearly show contact about this job.")).toBeInTheDocument();
    expect(screen.queryByText(/Both confirmed/)).not.toBeInTheDocument();
  });
  it("an AI approver marks a result wrong with a note; nothing else is changed", async () => {
    const { invalidate } = mount(); expand();
    const buttons = await screen.findAllByRole("button", { name: "AI is wrong" });
    // Suggestion, AI move and problem can each be marked wrong.
    expect(buttons).toHaveLength(3);
    fireEvent.click(buttons[0]);
    fireEvent.change(screen.getByLabelText("What was wrong? (optional)"), { target: { value: "He never came" } });
    fireEvent.click(screen.getByRole("button", { name: "Mark AI result wrong" }));
    await waitFor(() => expect(state.reject).toHaveBeenCalledWith(suggested.lead_id, { generation: 2, note: "He never came", reviewToken: review_token }));
    expect(state.accept).not.toHaveBeenCalled();
    expect(state.success).toHaveBeenCalledWith(expect.stringContaining("marked wrong"));
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ["job-start-scorecard"] });
  });
  it("reports a refused mark (result changed) and refreshes instead of claiming success", async () => {
    state.reject.mockRejectedValue(new Error("The AI result changed. Refresh and review it."));
    mount(); expand();
    fireEvent.click((await screen.findAllByRole("button", { name: "AI is wrong" }))[0]);
    fireEvent.click(screen.getByRole("button", { name: "Mark AI result wrong" }));
    await waitFor(() => expect(state.error).toHaveBeenCalledWith("The AI result changed. Refresh and review it."));
    expect(state.success).not.toHaveBeenCalled();
    expect(state.fetch.mock.calls.length).toBeGreaterThan(1);
  });
  it("is not offered to someone who is not an AI approver, nor for a result already marked", async () => {
    state.fetch.mockResolvedValue({ ...status, can_approve: false });
    mount(); expand();
    await screen.findByText("Customer reported a problem. Nothing was changed.");
    expect(screen.queryByRole("button", { name: "AI is wrong" })).not.toBeInTheDocument();
    cleanup();
    state.fetch.mockResolvedValue({ ...status, rows: [{ ...suggested, result: { ...suggested.result, rejected_by: "Ibraheem" } }] });
    mount(); expand();
    expect(await screen.findByText("Marked wrong by Ibraheem. Nothing was changed by the AI result.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "AI is wrong" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Move to Job in Progress" })).not.toBeInTheDocument();
  });
  it("Admin changes only the automatic moves they touched, with a reason", async () => {
    state.role = "admin";
    state.fetch.mockResolvedValue({ ...status, can_configure: true, auto_job_in_progress: true, auto_payment_pending: true });
    mount(); expand();
    expect(await screen.findByText(/Automatic: Tech Conversate Cx/)).toBeInTheDocument();
    const box = screen.getByLabelText("Payment Pending when the technician says completed");
    expect(box).toBeChecked();
    expect(screen.getByRole("button", { name: "Save setting" })).toBeDisabled();
    fireEvent.click(box);
    fireEvent.change(screen.getByLabelText("Reason for the change"), { target: { value: "Payment Pending stays manual for now" } });
    fireEvent.click(screen.getByRole("button", { name: "Save setting" }));
    await waitFor(() => expect(state.configure).toHaveBeenCalledWith({ mode: "on", reason: "Payment Pending stays manual for now",
      expectedChangedAt: status.changed_at, autoPaymentPending: false }));
  });
  it("Admin opens the scorecard on demand; it shows gates and wrong / missed jobs", async () => {
    state.role = "admin";
    state.fetch.mockResolvedValue({ ...status, can_configure: true });
    state.scorecard.mockResolvedValue({ days: 14, checks: 49, unavailable: 0, shared_quotes: 1,
      independent: [{ rule: "payment_pending", right_n: 4, wrong: 1, missed: 3 }],
      by_decision: [{ decision: "completed", total: 4, right_n: 4, wrong: 0, missed: 0, open: 0 }],
      gates: [{ rule: "payment_pending", judged: 4, right_n: 4, wrong: 0, missed: 3, recall: 0.57, ready: false, needs: "At least 20 judged." },
        { rule: "job_in_progress", judged: 0, right_n: 0, wrong: 0, ready: false, needs: "At least 15 judged." },
        { rule: "tech_conversate_cx", judged: 0, right_n: 0, wrong: 0, ready: false, needs: "At least 15 judged." }],
      review: [{ lead_id: "16500000-0000-4000-8000-0000000000e1", job_id: "SYN-E", decision: "not_yet", verdict: "missed", status_at_check: "scheduled",
        outcome_status: "payment_pending", checked_at: "2026-12-10T16:00:00Z", reviewed_by_name: null, review_note: null, quote: null }] });
    mount(); expand();
    const summary = await screen.findByText("AI accuracy (last 14 days)");
    expect(state.scorecard).not.toHaveBeenCalled();
    const details = summary.closest("details")!; details.open = true; fireEvent(details, new Event("toggle"));
    expect(await screen.findByText(/49 checks/)).toBeInTheDocument();
    expect(state.scorecard).toHaveBeenCalledWith(14);
    expect(screen.getByText(/57% of reviewed completions caught/)).toBeInTheDocument();
    expect(screen.getAllByText("not ready")).toHaveLength(3);
    expect(screen.getByText(/Automatic Tech Conversate Cx \(both sides talked\):/)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "SYN-E" })).toHaveAttribute("href", "/leads/16500000-0000-4000-8000-0000000000e1");
  });
  it("shows a scorecard failure with a retry", async () => {
    state.role = "admin";
    state.fetch.mockResolvedValue({ ...status, can_configure: true });
    state.scorecard.mockRejectedValue(new Error("Admin only"));
    mount(); expand();
    const details = (await screen.findByText("AI accuracy (last 14 days)")).closest("details")!;
    details.open = true; fireEvent(details, new Event("toggle"));
    expect(await screen.findByRole("alert")).toHaveTextContent("Admin only");
  });
  it("Processor gets no scorecard", async () => {
    mount(); expand();
    await screen.findByText("Customer reported a problem. Nothing was changed.");
    expect(screen.queryByText("AI accuracy (last 14 days)")).not.toBeInTheDocument();
  });
});

// Manager's request (2026-12-19, 20261231002900): work started, emergencies, Tech Conversate Cx.
describe("Tech Conversate Cx and work started", () => {
  const started = { ...base, lead_id: "16500000-0000-4000-8000-0000000000b7", job_id: "SYN-S", status: "tech_conversate_cx",
    result: { review_token, decision: "started", score: 100, applied: false, mode: "on", reason: "Tech is on site.", started_quote: "I'm here at Jane's", started_side: "technician",
      tech_quote: null, customer_quote: null, block_quote: null, block_side: null } };
  const emergency = { ...blocked, lead_id: "16500000-0000-4000-8000-0000000000b8", job_id: "SYN-R",
    result: { ...blocked.result, block_quote: "Family emergency, please postpone" } };
  it("a work-started result on a Tech Conversate Cx job is approved to Job in Progress, quoting who said it", async () => {
    state.fetch.mockResolvedValue({ ...status, rows: [started], total: 1 });
    mount(); expand();
    expect(await screen.findByText("Technician said the work has started. Waiting for approval — check it and move it to Job in Progress if right.")).toBeInTheDocument();
    expect(screen.getByText("Technician (work started):")).toBeInTheDocument();
    expect(screen.getByText("“I'm here at Jane's”")).toBeInTheDocument();
    // A Tech Conversate Cx job can be checked again.
    expect(screen.getByRole("button", { name: "Check again" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Move to Job in Progress" }));
    await waitFor(() => expect(state.accept).toHaveBeenCalledWith(started.lead_id, 2, "job_in_progress", review_token));
    expect(state.success).toHaveBeenCalledWith("SYN-S moved to Job in Progress");
  });
  it("an emergency postponement is an ordinary problem: no special flag, moves nothing, can be marked wrong", async () => {
    state.fetch.mockResolvedValue({ ...status, rows: [emergency], total: 1 });
    mount(); expand();
    expect(await screen.findByText("Customer reported a problem. Nothing was changed.")).toBeInTheDocument();
    expect(screen.getByText("Customer (problem):")).toBeInTheDocument();
    expect(screen.queryByText(/Job delayed/)).toBeNull();
    expect(screen.queryByRole("button", { name: /^Move to/ })).toBeNull();
    expect(screen.getByRole("button", { name: "AI is wrong" })).toBeInTheDocument();
  });
  it("Admin turns the automatic Tech Conversate Cx move off with a reason; only that change is sent", async () => {
    state.role = "admin";
    state.fetch.mockResolvedValue({ ...status, can_configure: true, auto_tech_conversate: true, auto_job_in_progress: true, auto_payment_pending: true });
    mount(); expand();
    const box = await screen.findByLabelText("Tech Conversate Cx when the technician and the customer both say they talked");
    expect(box).toBeChecked();
    expect(screen.getByLabelText("Job in Progress when the work has started (arrived, on site, working)")).toBeChecked();
    fireEvent.click(box);
    fireEvent.change(screen.getByLabelText("Reason for the change"), { target: { value: "Contact stays manual this week" } });
    fireEvent.click(screen.getByRole("button", { name: "Save setting" }));
    await waitFor(() => expect(state.configure).toHaveBeenCalledWith({ mode: "on", reason: "Contact stays manual this week",
      expectedChangedAt: status.changed_at, autoTechConversate: false }));
  });
});
