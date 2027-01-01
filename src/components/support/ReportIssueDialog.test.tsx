import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  invoke: vi.fn(),
  myRequests: [] as unknown[],
  toastError: vi.fn(),
}));

vi.mock("@/integrations/supabase/client", () => {
  const builder = () => {
    const proxy: unknown = new Proxy(function noop() {}, {
      get(_target, prop) {
        if (prop === "then") return (resolve: (v: unknown) => unknown) => Promise.resolve({ data: state.myRequests, error: null }).then(resolve);
        return () => proxy;
      },
    });
    return proxy;
  };
  return { supabase: { from: builder, functions: { invoke: state.invoke } } };
});
vi.mock("@/contexts/AuthContext", () => {
  const user = { id: "cs-1", email: "cs@example.test" };
  const profile = { full_name: "Synthetic CS", email: "cs@example.test" };
  return { useAuth: () => ({ user, role: "customer_service", profile }) };
});
vi.mock("sonner", () => ({ toast: { error: state.toastError, success: vi.fn(), info: vi.fn() } }));

const { default: ReportIssueDialog } = await import("./ReportIssueDialog");

function renderDialog() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <ReportIssueDialog open onOpenChange={vi.fn()} pagePath="/leads" pageTitle="Leads" />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  vi.clearAllMocks();
  state.myRequests = [];
});
afterEach(cleanup);

it("detects the sender and page without asking for a name or title", () => {
  renderDialog();
  expect(screen.getByTestId("support-request-sender").textContent).toBe("Sending as Synthetic CS · CS · from Leads");
  expect(screen.queryByLabelText(/title/i)).toBeNull();
  expect(screen.queryByLabelText(/your name/i)).toBeNull();
});

it("sends the request with the page and shows the request number", async () => {
  state.invoke.mockResolvedValue({ data: { ok: true, id: "r1", ref: 7, slack: "sent", screenshotsSaved: 0, screenshotsFailed: 0 }, error: null });
  renderDialog();
  const send = screen.getByRole("button", { name: "Send" });
  expect(send).toBeDisabled();
  fireEvent.change(screen.getByLabelText("What's happening?"), { target: { value: "Schedule save shows an error" } });
  fireEvent.click(screen.getByRole("switch"));
  fireEvent.click(send);
  await screen.findByText("Request #7 sent");
  expect(state.invoke).toHaveBeenCalledWith("support-requests", {
    body: expect.objectContaining({
      action: "submit", source: "crm", kind: "issue", message: "Schedule save shows an error", urgent: true, pagePath: "/leads", pageTitle: "Leads", screenshots: [],
    }),
  });
  expect(screen.getByText(/alerted on Slack/)).toBeInTheDocument();
});

it("feature requests are never sent as urgent", async () => {
  state.invoke.mockResolvedValue({ data: { ok: true, id: "r1", ref: 8, slack: "sent", screenshotsSaved: 0, screenshotsFailed: 0 }, error: null });
  renderDialog();
  fireEvent.click(screen.getByRole("switch"));
  fireEvent.click(screen.getByRole("radio", { name: /Request a feature/ }));
  expect(screen.queryByRole("switch")).toBeNull();
  fireEvent.change(screen.getByLabelText("What do you need?"), { target: { value: "Show last message on card" } });
  fireEvent.click(screen.getByRole("button", { name: "Send" }));
  await screen.findByText("Request #8 sent");
  expect(state.invoke.mock.calls[0][1].body).toMatchObject({ kind: "feature", urgent: false });
});

it("tells the user it is saved when only the Slack alert failed", async () => {
  state.invoke.mockResolvedValue({ data: { ok: true, id: "r1", ref: 9, slack: "failed", screenshotsSaved: 0, screenshotsFailed: 1 }, error: null });
  renderDialog();
  fireEvent.change(screen.getByLabelText("What's happening?"), { target: { value: "Map is blank" } });
  fireEvent.click(screen.getByRole("button", { name: "Send" }));
  await screen.findByText("Request #9 sent");
  expect(screen.getByText(/It's saved/)).toBeInTheDocument();
  expect(screen.getByText(/1 screenshot couldn't be attached/)).toBeInTheDocument();
  expect(state.toastError).not.toHaveBeenCalled();
});

it("keeps the typed message and shows the server's reason when sending is refused", async () => {
  const context = new Response(JSON.stringify({ error: "You've sent several requests in the last few minutes. Please wait a little and try again." }), { status: 429 });
  state.invoke.mockResolvedValue({ data: null, error: Object.assign(new Error("non-2xx"), { context }) });
  renderDialog();
  const box = screen.getByLabelText("What's happening?");
  fireEvent.change(box, { target: { value: "Leads page is slow" } });
  fireEvent.click(screen.getByRole("button", { name: "Send" }));
  await waitFor(() => expect(state.toastError).toHaveBeenCalledWith("Request not sent", {
    description: "You've sent several requests in the last few minutes. Please wait a little and try again.",
  }));
  expect((box as HTMLTextAreaElement).value).toBe("Leads page is slow");
  expect(screen.queryByText(/sent$/)).toBeNull();
});

it("lists the user's own recent requests with their status", async () => {
  state.myRequests = [
    { id: "a", ref: 3, kind: "issue", message: "Quote total wrong", status: "in_progress", review_note: "Fixing it today", created_at: new Date().toISOString() },
    { id: "b", ref: 2, kind: "feature", message: "Export button", status: "rejected", review_note: "Only Admin can export", created_at: new Date().toISOString() },
  ];
  renderDialog();
  await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
  expect(screen.getByText("Your requests")).toBeInTheDocument();
  expect(screen.getByText("Quote total wrong")).toBeInTheDocument();
  expect(screen.getByText("In progress")).toBeInTheDocument();
  expect(screen.getByText("Fixing it today")).toBeInTheDocument();
  expect(screen.getByText("Only Admin can export")).toBeInTheDocument();
  expect(screen.getByText("Reason:", { exact: false })).toBeInTheDocument();
});

it("keeps the form inside the dialog when an earlier request is long", async () => {
  const message = "Synthetic long request that used to stretch the form past the dialog edge. ".repeat(6).trim();
  state.myRequests = [{ id: "r13", ref: 13, kind: "feature", message, status: "new", review_note: null, created_at: "2026-12-30T10:00:00Z" }];
  renderDialog();
  // One-line text sizes an auto grid column to its full length; grid-cols-1 is minmax(0, 1fr),
  // so the column stays as wide as the dialog. (jsdom has no layout: widths are checked in a browser.)
  expect(await screen.findByText(message)).toHaveClass("truncate");
  expect(screen.getByRole("dialog")).toHaveClass("grid", "grid-cols-1");
  expect(screen.getByRole("radio", { name: /Request a feature/ })).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Send" })).toBeInTheDocument();
});
