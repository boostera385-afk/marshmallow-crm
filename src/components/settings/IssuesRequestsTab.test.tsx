import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  invoke: vi.fn(),
  rows: [] as unknown[],
  filters: [] as [string, unknown][],
  toastSuccess: vi.fn(),
  toastError: vi.fn(),
  toastInfo: vi.fn(),
  limits: [] as number[],
}));

vi.mock("@/integrations/supabase/client", () => {
  const builder = () => {
    const proxy: unknown = new Proxy(function noop() {}, {
      get(_target, prop) {
        if (prop === "then") return (resolve: (v: unknown) => unknown) => Promise.resolve({ data: state.rows, error: null }).then(resolve);
        if (prop === "in" || prop === "eq") return (column: string, value: unknown) => { state.filters.push([`${String(prop)}:${column}`, value]); return proxy; };
        if (prop === "limit") return (count: number) => { state.limits.push(count); return proxy; };
        return () => proxy;
      },
    });
    return proxy;
  };
  return {
    supabase: {
      from: builder,
      functions: { invoke: state.invoke },
      storage: { from: () => ({ createSignedUrls: async (paths: string[]) => ({ data: paths.map((path) => ({ path, signedUrl: `https://signed.example/${path}` })), error: null }) }) },
    },
  };
});
vi.mock("sonner", () => ({ toast: { error: state.toastError, success: state.toastSuccess, info: state.toastInfo } }));

const { default: IssuesRequestsTab } = await import("./IssuesRequestsTab");
const { deleteSupportRequests } = await import("@/lib/support-requests");

const row = (over: Record<string, unknown> = {}) => ({
  id: "00000000-0000-4000-8000-0000000000aa", ref: 12, kind: "issue", message: "Schedule save shows an error", is_urgent: true,
  status: "new", source: "crm", page_path: "/schedule", page_title: "Schedule", app_version: null, screenshot_paths: ["u/r/1.jpg"],
  reporter_name: "Synthetic CS", reporter_email: "cs@example.test", reporter_role: "customer_service", slack_status: "sent",
  reviewed_by_name: null, review_note: null, reviewed_at: null, resolved_at: null, created_at: new Date().toISOString(), ...over,
});

function renderTab() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  return render(<QueryClientProvider client={client}><IssuesRequestsTab /></QueryClientProvider>);
}

beforeEach(() => {
  vi.clearAllMocks();
  state.filters = [];
  state.limits = [];
  state.rows = [row()];
});
afterEach(cleanup);

it("shows open requests with sender, page, urgency and private screenshot links", async () => {
  renderTab();
  await screen.findByText("Schedule save shows an error");
  expect(state.filters).toContainEqual(["in:status", ["new", "approved", "in_progress"]]);
  expect(screen.getByText("Urgent")).toBeInTheDocument();
  expect(screen.getByText(/Synthetic CS/)).toBeInTheDocument();
  expect(screen.getByText(/CRM · Schedule/)).toBeInTheDocument();
  await waitFor(() => expect(screen.getByAltText("Screenshot 1 for request #12")).toHaveAttribute("src", "https://signed.example/u/r/1.jpg"));
});

it("approves with an optional comment through the server function", async () => {
  state.invoke.mockResolvedValue({ data: { ok: true, slack: "sent", report: row({ status: "approved" }) }, error: null });
  renderTab();
  fireEvent.click(await screen.findByRole("button", { name: "Approve" }));
  // Nothing is saved until the decision is confirmed.
  expect(state.invoke).not.toHaveBeenCalled();
  expect(screen.getByLabelText(/Comment/)).toBeInTheDocument();
  expect(screen.getByText("(optional)")).toBeInTheDocument();
  fireEvent.change(screen.getByLabelText(/Comment/), { target: { value: "  Starting this week  " } });
  fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Approve" }));
  await waitFor(() => expect(state.invoke).toHaveBeenCalledWith("support-requests", {
    body: { action: "set_status", id: "00000000-0000-4000-8000-0000000000aa", status: "approved", note: "Starting this week" },
  }));
  await waitFor(() => expect(state.toastSuccess).toHaveBeenCalledWith("Marked Approved", { description: undefined }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
});

it("approves without a comment when none is typed", async () => {
  state.invoke.mockResolvedValue({ data: { ok: true, slack: "sent", report: row({ status: "approved" }) }, error: null });
  renderTab();
  fireEvent.click(await screen.findByRole("button", { name: "Approve" }));
  fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Approve" }));
  await waitFor(() => expect(state.invoke).toHaveBeenCalledWith("support-requests", {
    body: { action: "set_status", id: "00000000-0000-4000-8000-0000000000aa", status: "approved" },
  }));
});

it("requires a reason before a request can be rejected", async () => {
  state.invoke.mockResolvedValue({ data: { ok: true, slack: "sent", report: row({ status: "rejected" }) }, error: null });
  renderTab();
  fireEvent.click(await screen.findByRole("button", { name: "Reject" }));
  const confirm = within(screen.getByRole("dialog")).getByRole("button", { name: "Reject" });
  expect(screen.getByText("(required)")).toBeInTheDocument();
  expect(confirm).toBeDisabled();
  fireEvent.change(screen.getByLabelText(/Reason for rejecting/), { target: { value: "Already in Settings" } });
  expect(confirm).not.toBeDisabled();
  fireEvent.click(confirm);
  await waitFor(() => expect(state.invoke).toHaveBeenCalledWith("support-requests", {
    body: { action: "set_status", id: "00000000-0000-4000-8000-0000000000aa", status: "rejected", note: "Already in Settings" },
  }));
});

it("shows the saved comment or reason on the request", async () => {
  state.rows = [row({ status: "rejected", review_note: "Duplicate of #11", reviewed_by_name: "Synthetic Admin" })];
  renderTab();
  expect(await screen.findByText("Duplicate of #11")).toBeInTheDocument();
  expect(screen.getByText("Reason · Synthetic Admin")).toBeInTheDocument();
});

it("reports a denied or failed status change instead of a false success, and keeps the reason", async () => {
  const context = new Response(JSON.stringify({ error: "Only an Admin can review requests." }), { status: 403 });
  state.invoke.mockResolvedValue({ data: null, error: Object.assign(new Error("non-2xx"), { context }) });
  renderTab();
  fireEvent.click(await screen.findByRole("button", { name: "Reject" }));
  fireEvent.change(screen.getByLabelText(/Reason for rejecting/), { target: { value: "Not needed" } });
  fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Reject" }));
  await waitFor(() => expect(state.toastError).toHaveBeenCalledWith("Status not changed", { description: "Only an Admin can review requests." }));
  expect(state.toastSuccess).not.toHaveBeenCalled();
  expect((screen.getByLabelText(/Reason for rejecting/) as HTMLTextAreaElement).value).toBe("Not needed");
});

it("offers a Slack resend only when the alert did not go out", async () => {
  state.rows = [row({ slack_status: "failed" })];
  state.invoke.mockResolvedValue({ data: { ok: true, slack: "sent" }, error: null });
  renderTab();
  fireEvent.click(await screen.findByRole("button", { name: /Resend/ }));
  await waitFor(() => expect(state.invoke).toHaveBeenCalledWith("support-requests", { body: { action: "resend", id: "00000000-0000-4000-8000-0000000000aa" } }));
});

it("filters closed requests by status and type", async () => {
  state.rows = [];
  renderTab();
  await screen.findByText(/Nothing here/);
  fireEvent.click(screen.getByRole("tab", { name: "Done" }));
  fireEvent.click(screen.getByRole("tab", { name: "Features" }));
  await waitFor(() => expect(state.filters).toContainEqual(["eq:kind", "feature"]));
  expect(state.filters).toContainEqual(["in:status", ["done"]]);
  expect(screen.queryByRole("button", { name: /Resend/ })).toBeNull();
});

it("opens screenshots inside the CRM with close and next/previous, not in a new tab", async () => {
  state.rows = [row({ screenshot_paths: ["u/r/1.jpg", "u/r/2.jpg"] })];
  renderTab();
  const first = await screen.findByRole("button", { name: "View screenshot 1 for request #12" });
  expect(document.querySelector('a[target="_blank"]')).toBeNull();
  await waitFor(() => expect(screen.getByAltText("Screenshot 2 for request #12")).toHaveAttribute("src", "https://signed.example/u/r/2.jpg"));
  fireEvent.click(first);
  expect(await screen.findByText("Screenshot 1 of 2 · use ← → to switch")).toBeInTheDocument();
  expect(screen.getByAltText("Issue #12: screenshot 1")).toHaveAttribute("src", "https://signed.example/u/r/1.jpg");
  fireEvent.click(screen.getByRole("button", { name: "Next screenshot" }));
  expect(screen.getByAltText("Issue #12: screenshot 2")).toHaveAttribute("src", "https://signed.example/u/r/2.jpg");
  fireEvent.keyDown(window, { key: "ArrowLeft" });
  expect(screen.getByAltText("Issue #12: screenshot 1")).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Close" }));
  await waitFor(() => expect(screen.queryByAltText("Issue #12: screenshot 1")).toBeNull());
});

const ID = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const closed = (n: number, over: Record<string, unknown> = {}) => row({ id: ID(n), ref: n, status: "done", message: `Request ${n}`, screenshot_paths: [], ...over });
const confirmDelete = () => fireEvent.click(within(screen.getByRole("alertdialog")).getByRole("button", { name: "Delete" }));

it("says Done requests are kept until an Admin deletes them", async () => {
  renderTab();
  expect(await screen.findByText(/Done requests are kept until an Admin deletes them/)).toBeInTheDocument();
});

it("deletes one request only after confirming", async () => {
  state.rows = [closed(8), closed(9)];
  state.invoke.mockResolvedValue({ data: { ok: true, refs: [8], skipped: 0, logged: true }, error: null });
  renderTab();
  fireEvent.click(await screen.findByRole("button", { name: "Delete request #8" }));
  expect(screen.getByText("Delete request #8?")).toBeInTheDocument();
  expect(screen.getByText(/can't be undone/)).toBeInTheDocument();
  expect(state.invoke).not.toHaveBeenCalled();
  confirmDelete();
  await waitFor(() => expect(state.invoke).toHaveBeenCalledWith("support-requests", { body: { action: "delete", ids: [ID(8)] } }));
  await waitFor(() => expect(state.toastSuccess).toHaveBeenCalledWith("Deleted 1 request", { description: undefined }));
  await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
});

it("deletes nothing when cancelled", async () => {
  state.rows = [closed(8)];
  renderTab();
  fireEvent.click(await screen.findByRole("button", { name: "Delete request #8" }));
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
  expect(state.invoke).not.toHaveBeenCalled();
});

it("Select all takes the closed requests on screen, never open ones", async () => {
  state.rows = [closed(8), closed(9, { status: "rejected" }), row({ id: ID(10), ref: 10, status: "in_progress" })];
  state.invoke.mockResolvedValue({ data: { ok: true, refs: [8, 9], skipped: 0, logged: true }, error: null });
  renderTab();
  fireEvent.click(screen.getByRole("tab", { name: "All" }));
  fireEvent.click(await screen.findByRole("checkbox", { name: "Select all closed (2)" }));
  expect(screen.queryByRole("checkbox", { name: "Select request #10" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Delete request #10" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Delete selected (2)" }));
  expect(screen.getByText("Delete 2 requests?")).toBeInTheDocument();
  confirmDelete();
  await waitFor(() => expect(state.invoke).toHaveBeenCalledWith("support-requests", { body: { action: "delete", ids: [ID(8), ID(9)] } }));
  await waitFor(() => expect(screen.queryByRole("button", { name: /Delete selected/ })).toBeNull());
});

it("forgets the selection when the tab or type changes", async () => {
  state.rows = [closed(8)];
  renderTab();
  fireEvent.click(await screen.findByRole("checkbox", { name: "Select request #8" }));
  expect(screen.getByRole("button", { name: "Delete selected (1)" })).toBeInTheDocument();
  fireEvent.click(screen.getByRole("tab", { name: "Done" }));
  await screen.findByRole("checkbox", { name: "Select request #8" });
  expect(screen.queryByRole("button", { name: /Delete selected/ })).toBeNull();
});

it("reports a refused delete and keeps the selection for another try", async () => {
  state.rows = [closed(8)];
  const context = new Response(JSON.stringify({ error: "Only an Admin can delete requests." }), { status: 403 });
  state.invoke.mockResolvedValue({ data: null, error: Object.assign(new Error("non-2xx"), { context }) });
  renderTab();
  fireEvent.click(await screen.findByRole("checkbox", { name: "Select request #8" }));
  fireEvent.click(screen.getByRole("button", { name: "Delete selected (1)" }));
  confirmDelete();
  await waitFor(() => expect(state.toastError).toHaveBeenCalledWith("Requests not deleted", { description: "Only an Admin can delete requests." }));
  expect(state.toastSuccess).not.toHaveBeenCalled();
  expect(await screen.findByRole("button", { name: "Delete selected (1)" })).toBeInTheDocument();
});

it("says when a request was skipped or the log could not be saved", async () => {
  state.rows = [closed(8), closed(9)];
  state.invoke.mockResolvedValue({ data: { ok: true, refs: [8], skipped: 1, logged: false }, error: null });
  renderTab();
  fireEvent.click(await screen.findByRole("checkbox", { name: "Select all (2)" }));
  fireEvent.click(screen.getByRole("button", { name: "Delete selected (2)" }));
  confirmDelete();
  await waitFor(() => expect(state.toastSuccess).toHaveBeenCalledWith("Deleted 1 request", {
    description: "1 request skipped: reopened or already deleted. The activity log entry couldn't be saved.",
  }));
});

it("loads older requests 100 at a time", async () => {
  state.rows = Array.from({ length: 101 }, (_, index) => closed(index + 1));
  renderTab();
  await screen.findByText("Request 1");
  expect(screen.queryByText("Request 101")).toBeNull();
  fireEvent.click(screen.getByText("Load more"));
  await screen.findByText("Request 101");
  expect(state.limits).toEqual([101, 201]);
  expect(screen.queryByText("Load more")).toBeNull();
  expect(screen.getByText("Select all (101)")).toBeInTheDocument();
});

it("deletes more than 100 in batches and keeps the count when a later batch fails", async () => {
  const context = new Response(JSON.stringify({ error: "Requests are unavailable right now." }), { status: 503 });
  const first = Array.from({ length: 100 }, (_, index) => index + 1);
  state.invoke
    .mockResolvedValueOnce({ data: { ok: true, refs: first, skipped: 0, logged: true }, error: null })
    .mockResolvedValueOnce({ data: null, error: Object.assign(new Error("non-2xx"), { context }) });
  expect(await deleteSupportRequests(Array.from({ length: 101 }, (_, index) => ID(index + 1))))
    .toEqual({ refs: first, skipped: 0, logged: true, error: "Requests are unavailable right now." });
  expect(state.invoke.mock.calls.map((call) => call[1].body.ids.length)).toEqual([100, 1]);
});
