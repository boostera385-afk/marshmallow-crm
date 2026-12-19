import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AiJobAlertItem } from "@/lib/ai-job-alerts";
import AiJobStatusPopup from "./AiJobStatusPopup";
import { NotificationPopupProvider, useNotificationPopupSlot } from "./popup-slot";

const state = vi.hoisted(() => ({
  eligible: true, items: [] as AiJobAlertItem[], markRead: vi.fn(), refresh: vi.fn(), accept: vi.fn(), reject: vi.fn(), success: vi.fn(), error: vi.fn(), navigate: vi.fn(),
}));
vi.mock("@/hooks/useAiJobAlerts", () => ({ useAiJobAlerts: () => ({ eligible: state.eligible, items: state.items, markRead: state.markRead, refresh: state.refresh }) }));
vi.mock("@/lib/job-start-monitor", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/job-start-monitor")>()), acceptJobStartSuggestion: state.accept, rejectJobStartResult: state.reject,
}));
vi.mock("sonner", () => ({ toast: { success: state.success, error: state.error } }));
vi.mock("react-router-dom", async (importOriginal) => ({ ...(await importOriginal<typeof import("react-router-dom")>()), useNavigate: () => state.navigate }));

const suggestion: AiJobAlertItem = {
  key: "ai_job_suggestion:lead-1", kind: "ai_job_suggestion", notificationIds: ["n1", "n2"], leadId: "lead-1",
  message: "\"Jane\" (MM-1): the work has started. Approval needed: check and move it to Job in Progress. Technician said: \"I'm here at Jane's\"", createdAt: "2026-12-09T10:00:00Z",
  jobId: "MM-1", customerName: "Jane", techName: "Sam", serviceType: "AC Repair", leadStatus: "scheduled",
};
const payment: AiJobAlertItem = {
  ...suggestion, key: "ai_payment_pending:lead-2", kind: "ai_payment_pending", notificationIds: ["n3"], leadId: "lead-2", jobId: "MM-2", customerName: "Rob",
  message: "AI moved \"Rob\" (MM-2) to Payment Pending. Technician said: \"Job done\"", leadStatus: "payment_pending",
};

function Other() { return useNotificationPopupSlot("jobInProgress", true) ? <p>Job in Progress reminder</p> : null; }
function mount() {
  const client = new QueryClient();
  const invalidate = vi.spyOn(client, "invalidateQueries");
  render(<QueryClientProvider client={client}><MemoryRouter><NotificationPopupProvider><AiJobStatusPopup /><Other /></NotificationPopupProvider></MemoryRouter></QueryClientProvider>);
  return { invalidate };
}
beforeEach(() => {
  state.eligible = true; state.items = [suggestion];
  for (const fn of [state.markRead, state.refresh, state.success, state.error, state.navigate]) fn.mockReset();
  state.markRead.mockResolvedValue(undefined);
  state.accept.mockReset().mockResolvedValue({ saved: true });
  state.reject.mockReset().mockResolvedValue({ saved: true });
});
afterEach(cleanup);

describe("AI job status pop-up", () => {
  it("shows a work-started approval with the AI tag and the technician's words, ahead of the Job in Progress reminder", () => {
    mount();
    const dialog = screen.getByRole("dialog", { name: "AI approval · Job in Progress: Jane" });
    expect(dialog).toHaveTextContent("AI");
    expect(dialog).toHaveTextContent("The work has started. Check it and approve");
    expect(dialog).toHaveTextContent("Technician said: \"I'm here at Jane's\"");
    expect(screen.queryByText("Job in Progress reminder")).toBeNull();
  });
  it("moves the job through the server and closes the card only after it saved", async () => {
    const { invalidate } = mount();
    fireEvent.click(screen.getByRole("button", { name: "Move to Job in Progress" }));
    await waitFor(() => expect(state.accept).toHaveBeenCalledWith("lead-1", undefined, "job_in_progress"));
    expect(state.success).toHaveBeenCalledWith("MM-1 moved to Job in Progress");
    expect(state.markRead).toHaveBeenCalledWith(["n1", "n2"]);
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ["leads"] });
  });
  it("keeps the card and shows the server's reason when the move is refused", async () => {
    state.accept.mockRejectedValue(new Error("The AI suggestion changed. Refresh and review it."));
    mount();
    fireEvent.click(screen.getByRole("button", { name: "Move to Job in Progress" }));
    await waitFor(() => expect(state.error).toHaveBeenCalledWith("The AI suggestion changed. Refresh and review it."));
    expect(state.markRead).not.toHaveBeenCalled();
    expect(state.refresh).toHaveBeenCalled();
    expect(state.success).not.toHaveBeenCalled();
  });
  it("ignores a second click while the move is saving", async () => {
    let release: (value: { saved: true }) => void = () => undefined;
    state.accept.mockReturnValue(new Promise((resolve) => { release = resolve; }));
    mount();
    const button = screen.getByRole("button", { name: "Move to Job in Progress" });
    fireEvent.click(button); fireEvent.click(button);
    expect(state.accept).toHaveBeenCalledTimes(1);
    release({ saved: true });
    await waitFor(() => expect(state.success).toHaveBeenCalled());
  });
  it("does not offer a move once the lead left Scheduled", () => {
    state.items = [{ ...suggestion, leadStatus: "job_in_progress" }];
    mount();
    expect(screen.queryByRole("button", { name: "Move to Job in Progress" })).toBeNull();
    expect(screen.getByRole("status")).toHaveTextContent("status has changed");
  });
  it("shows an AI move to Payment Pending with nothing to accept; Open lead marks it read", () => {
    state.items = [payment, suggestion];
    mount();
    expect(screen.getByRole("dialog", { name: "AI moved to Payment Pending: Rob" })).toHaveTextContent("Technician says the job is completed");
    expect(screen.getByText("1 of 2")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Move to Job in Progress" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /Open lead/ }));
    expect(state.markRead).toHaveBeenCalledWith(["n3"]);
    expect(state.navigate).toHaveBeenCalledWith("/leads/lead-2");
  });
  it("dismisses one card or all of them", () => {
    state.items = [payment, suggestion];
    mount();
    fireEvent.click(screen.getByRole("button", { name: "Dismiss all (2)" }));
    expect(state.markRead).toHaveBeenCalledWith(["n3", "n1", "n2"]);
  });
  it("Trial: a Payment Pending approval moves the job to Payment Pending through the server", async () => {
    state.items = [{ ...payment, key: "ai_payment_suggestion:lead-2", kind: "ai_payment_suggestion", leadStatus: "job_in_progress",
      message: "\"Rob\" (MM-2): the technician says the job is completed. Trial: check and move it to Payment Pending. Technician said: \"Job done\"" }];
    mount();
    const dialog = screen.getByRole("dialog", { name: "AI approval · Payment Pending: Rob" });
    expect(dialog).toHaveTextContent("Technician said: \"Job done\"");
    expect(screen.queryByRole("button", { name: "Move to Job in Progress" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Move to Payment Pending" }));
    await waitFor(() => expect(state.accept).toHaveBeenCalledWith("lead-2", undefined, "payment_pending"));
    expect(state.success).toHaveBeenCalledWith("MM-2 moved to Payment Pending");
    expect(state.markRead).toHaveBeenCalledWith(["n3"]);
  });
  it("Trial: no Payment Pending approval once the lead is already Payment Pending or Paid", () => {
    state.items = [{ ...payment, key: "ai_payment_suggestion:lead-2", kind: "ai_payment_suggestion", leadStatus: "paid" }];
    mount();
    expect(screen.queryByRole("button", { name: /Move to/ })).toBeNull();
    expect(screen.getByRole("status")).toHaveTextContent("status has changed");
  });
  it("renders nothing for roles that do not get AI alerts", () => {
    state.eligible = false;
    mount();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByText("Job in Progress reminder")).toBeInTheDocument();
  });
});

// 20261231002800: the approver can say the AI was wrong from the pop-up.
describe("AI is wrong from the pop-up", () => {
  it("marks the AI result wrong, never moves the job, and closes the card only after it saved", async () => {
    const { invalidate } = mount();
    fireEvent.click(screen.getByRole("button", { name: "AI is wrong" }));
    await waitFor(() => expect(state.reject).toHaveBeenCalledWith("lead-1"));
    expect(state.accept).not.toHaveBeenCalled();
    expect(state.success).toHaveBeenCalledWith(expect.stringContaining("MM-1 marked wrong"));
    expect(state.markRead).toHaveBeenCalledWith(["n1", "n2"]);
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ["job-start-scorecard"] });
  });
  it("keeps the card and shows the server's reason when it is refused", async () => {
    state.reject.mockRejectedValue(new Error("Only the AI approver can mark AI results wrong"));
    mount();
    fireEvent.click(screen.getByRole("button", { name: "AI is wrong" }));
    await waitFor(() => expect(state.error).toHaveBeenCalledWith("Only the AI approver can mark AI results wrong"));
    expect(state.markRead).not.toHaveBeenCalled();
    expect(state.refresh).toHaveBeenCalled();
    expect(screen.getByRole("dialog")).toBeInTheDocument();
  });
  it("is offered for a job the AI moved, too", () => {
    state.items = [payment];
    mount();
    expect(screen.getByRole("button", { name: "AI is wrong" })).toBeEnabled();
  });
});

// Manager's request (2026-12-19, 20261231002900): Tech Conversate Cx approvals, work
// started from Tech Conversate Cx, and the red "Job delayed" flag that moves nothing.
describe("Tech Conversate Cx and Job delayed alerts", () => {
  const conversate: AiJobAlertItem = {
    ...suggestion, key: "ai_conversate_suggestion:lead-3", kind: "ai_conversate_suggestion", notificationIds: ["n5"], leadId: "lead-3", jobId: "MM-3",
    customerName: "Kim", message: "\"Kim\" (MM-3): only the customer says the technician contacted them. Check and move it to Tech Conversate Cx. Customer said: \"He called me\"",
  };
  const delayed: AiJobAlertItem = {
    ...suggestion, key: "ai_job_delayed:lead-4", kind: "ai_job_delayed", notificationIds: ["n6"], leadId: "lead-4", jobId: "MM-4", customerName: "Lee",
    message: "\"Lee\" (MM-4): the job may not go ahead as agreed. Nothing was moved. Customer said: \"Family emergency, please postpone\"",
  };
  it("a contact approval moves a Scheduled job to Tech Conversate Cx through the server", async () => {
    state.items = [conversate];
    mount();
    const dialog = screen.getByRole("dialog", { name: "AI approval · Tech Conversate Cx: Kim" });
    expect(dialog).toHaveTextContent("Customer said: \"He called me\"");
    expect(screen.queryByRole("button", { name: "Move to Job in Progress" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Move to Tech Conversate Cx" }));
    await waitFor(() => expect(state.accept).toHaveBeenCalledWith("lead-3", undefined, "tech_conversate_cx"));
    expect(state.success).toHaveBeenCalledWith("MM-3 moved to Tech Conversate Cx");
  });
  it("no Tech Conversate Cx move once the job left Scheduled", () => {
    state.items = [{ ...conversate, leadStatus: "tech_conversate_cx" }];
    mount();
    expect(screen.queryByRole("button", { name: /Move to/ })).toBeNull();
    expect(screen.getByRole("status")).toHaveTextContent("status has changed");
  });
  it("a work-started approval still moves a Tech Conversate Cx job to Job in Progress", async () => {
    state.items = [{ ...suggestion, leadStatus: "tech_conversate_cx" }];
    mount();
    fireEvent.click(screen.getByRole("button", { name: "Move to Job in Progress" }));
    await waitFor(() => expect(state.accept).toHaveBeenCalledWith("lead-1", undefined, "job_in_progress"));
  });
  it("a Job delayed flag is shown in red with the person's words and offers no move", () => {
    state.items = [delayed];
    mount();
    const dialog = screen.getByRole("dialog", { name: "AI flag · Job delayed: Lee" });
    expect(dialog).toHaveTextContent("Emergency or delay reported. Nothing was moved");
    expect(dialog).toHaveTextContent("Customer said: \"Family emergency, please postpone\"");
    expect(dialog.className).toContain("border-red-500/60");
    expect(screen.queryByRole("button", { name: /Move to/ })).toBeNull();
    expect(screen.queryByRole("status")).toBeNull();
    expect(screen.getByRole("button", { name: "AI is wrong" })).toBeInTheDocument();
  });
  it("an AI move to Tech Conversate Cx is information only", () => {
    state.items = [{ ...conversate, key: "ai_tech_conversate:lead-3", kind: "ai_tech_conversate", leadStatus: "tech_conversate_cx",
      message: "AI moved \"Kim\" (MM-3) to Tech Conversate Cx: the technician and the customer both say they talked." }];
    mount();
    expect(screen.getByRole("dialog", { name: "AI moved to Tech Conversate Cx: Kim" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Move to/ })).toBeNull();
    expect(screen.queryByRole("status")).toBeNull();
  });
});
