import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { AiStatusExplanation } from "@/lib/job-start-monitor";
import AiStatusBadge from "./AiStatusBadge";

const state = vi.hoisted(() => ({
  role: "processor" as string,
  user: { id: "synthetic-user" },
  explain: vi.fn(),
}));
vi.mock("@/contexts/AuthContext", () => ({ useAuth: () => ({ user: state.user, role: state.role }) }));
vi.mock("@/lib/job-start-monitor", () => ({ fetchAiStatusExplanation: state.explain }));

const LEAD = "17000000-0000-4000-8000-0000000000a1";
const explained = (overrides: Partial<AiStatusExplanation> = {}): AiStatusExplanation => ({
  lead_id: LEAD, job_id: "EX-A", status: "job_in_progress", status_source: "ai",
  move: {
    at: "2026-12-09T12:00:00Z", by: "AI Job in Progress", status_from: "scheduled", status_to: "job_in_progress",
    message: 'AI moved EX-A to Job in Progress. Customer said: "Yes he came, he is working". Technician said: "On site now". Agreed schedule unchanged.',
  },
  last_check: { checked_at: "2026-12-09T12:05:00Z", decision: "not_yet", reason: null },
  ...overrides,
});

function renderBadge(lead: { id?: string | null; status?: string | null; status_source?: string | null }, onParentClick = vi.fn()) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const view = render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <div onClick={onParentClick}>
          <AiStatusBadge lead={lead} />
          <AiStatusBadge lead={lead} />
        </div>
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return { ...view, onParentClick };
}

beforeEach(() => {
  state.role = "processor";
  state.explain.mockReset();
  state.explain.mockResolvedValue(explained());
});
afterEach(cleanup);

it("marks a Job in Progress the AI set, without reading anything until opened", () => {
  renderBadge({ id: LEAD, status: "job_in_progress", status_source: "ai" });
  expect(screen.getAllByRole("button", { name: /Set by AI: the work has started/ })[0]).toHaveTextContent("AI");
  expect(state.explain).not.toHaveBeenCalled();
});

it("marks a Payment Pending the AI set from the technician's words", () => {
  renderBadge({ id: LEAD, status: "payment_pending", status_source: "ai" });
  expect(screen.getAllByRole("button", { name: /Set by AI: the technician said the job is completed/ })).toHaveLength(2);
});

it.each([
  { status: "job_in_progress", status_source: null },
  { status: "job_in_progress" },
  { status: "payment_pending", status_source: null },
  // The AI never sets these; a stray marker shows nothing.
  { status: "paid", status_source: "ai" },
  { status: "scheduled", status_source: "ai" },
])("shows nothing when a person set the status: %o", (lead) => {
  renderBadge({ id: LEAD, ...lead });
  expect(screen.queryByRole("button")).toBeNull();
});

it("Processor: tapping opens the AI decision with the move, the quotes and when; the card click is not triggered", async () => {
  const { onParentClick } = renderBadge({ id: LEAD, status: "job_in_progress", status_source: "ai" });
  fireEvent.click(screen.getAllByRole("button", { name: /Show AI decision details/ })[0]);
  expect(await screen.findByText("Yes he came, he is working")).toBeInTheDocument();
  expect(screen.getByText("On site now")).toBeInTheDocument();
  expect(screen.getByText(/AI decision · Job in Progress/)).toBeInTheDocument();
  expect(screen.getByText("Scheduled")).toBeInTheDocument();
  expect(screen.getByText(/The technician or the customer said the work has started/)).toBeInTheDocument();
  expect(screen.getByText(/Moved .* by AI Job in Progress · agreed schedule unchanged/)).toBeInTheDocument();
  expect(screen.getByRole("link", { name: /Open AI Job in Progress/ })).toHaveAttribute("href", "/notifications");
  expect(state.explain).toHaveBeenCalledTimes(1);
  expect(state.explain).toHaveBeenCalledWith(LEAD);
  expect(onParentClick).not.toHaveBeenCalled();
});

it("Processor: hovering with a mouse opens it; the two tags of one lead share one read", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  try {
    renderBadge({ id: LEAD, status: "job_in_progress", status_source: "ai" });
    const [first, second] = screen.getAllByRole("button", { name: /Show AI decision details/ });
    fireEvent.mouseEnter(first);
    await act(async () => { await vi.advanceTimersByTimeAsync(200); });
    expect(await screen.findByText("Yes he came, he is working")).toBeInTheDocument();
    fireEvent.mouseLeave(first);
    await act(async () => { await vi.advanceTimersByTimeAsync(300); });
    fireEvent.click(second);
    await screen.findAllByText("Yes he came, he is working");
    expect(state.explain).toHaveBeenCalledTimes(1);
  } finally { vi.useRealTimers(); }
});

it.each(["customer_service", "cs_admin", "opr", "opr_admin"])("%s sees the short reason only and nothing is read", async (role) => {
  state.role = role;
  renderBadge({ id: LEAD, status: "payment_pending", status_source: "ai" });
  fireEvent.click(screen.getAllByRole("button", { name: /Show AI decision details/ })[0]);
  expect(await screen.findByText(/The technician said the job is completed/)).toBeInTheDocument();
  expect(screen.getByText("Chat details are visible to Admin and Processor.")).toBeInTheDocument();
  expect(screen.queryByRole("link", { name: /Open AI Job in Progress/ })).toBeNull();
  expect(state.explain).not.toHaveBeenCalled();
});

it("a failed read keeps the short reason and says details are unavailable, not that the status is wrong", async () => {
  state.explain.mockRejectedValue(new Error("network"));
  renderBadge({ id: LEAD, status: "job_in_progress", status_source: "ai" });
  fireEvent.click(screen.getAllByRole("button", { name: /Show AI decision details/ })[0]);
  // The hook retries once before giving up.
  expect(await screen.findByText(/Details are unavailable right now/, undefined, { timeout: 4000 })).toBeInTheDocument();
  expect(screen.getByText(/The technician or the customer said the work has started/)).toBeInTheDocument();
});

it("says so when the server has no AI log line for this status", async () => {
  state.explain.mockResolvedValue(explained({ move: null, last_check: null }));
  renderBadge({ id: LEAD, status: "job_in_progress", status_source: "ai" });
  fireEvent.click(screen.getAllByRole("button", { name: /Show AI decision details/ })[0]);
  expect(await screen.findByText("No AI log line was recorded for this status.")).toBeInTheDocument();
});

it("shows an unusual log line as written instead of dropping it", async () => {
  state.explain.mockResolvedValue(explained({ move: { at: "2026-12-09T12:00:00Z", by: "AI Payment Pending", status_from: "job_in_progress", status_to: "payment_pending", message: "Moved after review." } }));
  renderBadge({ id: LEAD, status: "payment_pending", status_source: "ai" });
  fireEvent.click(screen.getAllByRole("button", { name: /Show AI decision details/ })[0]);
  await waitFor(() => expect(screen.getByText("Moved after review.")).toBeInTheDocument());
});

it("without a lead id it shows the short reason and reads nothing", async () => {
  renderBadge({ status: "job_in_progress", status_source: "ai" });
  fireEvent.click(screen.getAllByRole("button", { name: /Show AI decision details/ })[0]);
  expect(await screen.findByText(/The technician or the customer said the work has started/)).toBeInTheDocument();
  expect(state.explain).not.toHaveBeenCalled();
});
