import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import LeadCancellationRequests from "./LeadCancellationRequests";

const state = vi.hoisted(() => ({
  role: "cs_admin", requests: [] as Record<string, unknown>[], reads: 0, rpc: vi.fn(), success: vi.fn(), error: vi.fn(),
}));
vi.mock("@/contexts/AuthContext", () => ({ useAuth: () => ({ role: state.role, user: { id: "me" }, profile: null }) }));
vi.mock("sonner", () => ({ toast: { success: state.success, error: state.error } }));
vi.mock("@/lib/realtime", () => ({ subscribeToTableChanges: () => () => undefined }));
vi.mock("@/integrations/supabase/client", () => ({ supabase: {
  rpc: state.rpc,
  from: (table: string) => {
    const rows = () => {
      if (table === "lead_cancellation_requests") { state.reads += 1; return state.requests; }
      if (table === "leads") return state.requests.map((r) => ({ id: r.lead_id, job_id: `LD-${r.id}`, customer_name: `Customer ${r.id}`, status: "cancellation_requested" }));
      return [];
    };
    const query = { select: () => query, eq: () => query, in: () => query, order: () => query,
      then: (resolve: (value: unknown) => unknown) => Promise.resolve({ data: rows(), error: null }).then(resolve) };
    return query;
  },
} }));

const request = (id: string, by: string) => ({ id, lead_id: `lead-${id}`, previous_status: "scheduled", requested_by: null, requested_by_name: null, requested_by_role: by, comment: "No longer needed", status: "pending" });
const mount = () => render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><LeadCancellationRequests /></QueryClientProvider>);
const approveButtons = () => screen.queryAllByRole("button", { name: "Approve cancellation" });
async function approveFirst() {
  fireEvent.click(approveButtons()[0]);
  fireEvent.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Approve cancellation" }));
}

beforeEach(() => {
  state.role = "cs_admin"; state.reads = 0;
  state.requests = [request("cs", "customer_service"), request("csa", "cs_admin"), request("proc", "processor")];
  state.rpc.mockReset(); state.success.mockReset(); state.error.mockReset();
});
afterEach(() => { cleanup(); vi.useRealTimers(); });

describe("Lead Cancellation Requests for CS Admin", () => {
  it("lists every request but offers a decision only on Customer Service ones", async () => {
    mount();
    await screen.findByText("Customer cs");
    expect(screen.getByText("3 pending requests")).toBeInTheDocument();
    expect(approveButtons()).toHaveLength(1);
    expect(screen.getByText("Waiting for Admin or Processor approval")).toBeInTheDocument();
    expect(screen.getByText("Waiting for Admin approval")).toBeInTheDocument();
  });

  it.each([["admin", 3], ["processor", 2], ["customer_service", 0]])("%s can decide %i of the three", async (role, count) => {
    state.role = role;
    mount();
    await screen.findByText("Customer cs");
    expect(approveButtons()).toHaveLength(count);
  });

  it("approves through the shared server review and re-reads the queue", async () => {
    state.rpc.mockImplementation(async () => { state.requests = state.requests.slice(1); return { data: { saved: true, id: "cs", status: "cancelled" }, error: null }; });
    mount();
    await screen.findByText("Customer cs");
    await approveFirst();
    await waitFor(() => expect(state.success).toHaveBeenCalledWith("Lead cancelled"));
    expect(state.rpc).toHaveBeenCalledWith("workflow_requests", { p_input: expect.objectContaining({ kind: "cancellation", requestId: "cs", leadId: "lead-cs", decision: "approved" }) });
    await waitFor(() => expect(screen.queryByText("Customer cs")).not.toBeInTheDocument());
  });

  it("drops a request somebody else already decided after the server refuses it", async () => {
    state.rpc.mockImplementation(async () => { state.requests = state.requests.slice(1); return { data: null, error: { message: "This cancellation request was already reviewed. Refresh the page." } }; });
    mount();
    await screen.findByText("Customer cs");
    await approveFirst();
    await waitFor(() => expect(state.error).toHaveBeenCalledWith("This cancellation request was already reviewed. Refresh the page."));
    expect(state.success).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.queryByText("Customer cs")).not.toBeInTheDocument());
  });

  it.each([["cs_admin", 2], ["admin", 1]])("re-reads on a timer only where realtime cannot report removals: %s", async (role, reads) => {
    vi.useFakeTimers();
    state.role = role;
    mount();
    await act(async () => { await vi.advanceTimersByTimeAsync(1); });
    await act(async () => { await vi.advanceTimersByTimeAsync(30_000); });
    expect(state.reads).toBe(reads);
  });
});
