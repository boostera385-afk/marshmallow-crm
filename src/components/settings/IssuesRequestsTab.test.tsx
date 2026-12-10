import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  invoke: vi.fn(),
  rows: [] as unknown[],
  filters: [] as [string, unknown][],
  toastSuccess: vi.fn(),
  toastError: vi.fn(),
}));

vi.mock("@/integrations/supabase/client", () => {
  const builder = () => {
    const proxy: unknown = new Proxy(function noop() {}, {
      get(_target, prop) {
        if (prop === "then") return (resolve: (v: unknown) => unknown) => Promise.resolve({ data: state.rows, error: null }).then(resolve);
        if (prop === "in" || prop === "eq") return (column: string, value: unknown) => { state.filters.push([`${String(prop)}:${column}`, value]); return proxy; };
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
vi.mock("sonner", () => ({ toast: { error: state.toastError, success: state.toastSuccess } }));

const { default: IssuesRequestsTab } = await import("./IssuesRequestsTab");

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
