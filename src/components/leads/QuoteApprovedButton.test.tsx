import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  role: "customer_service" as string, result: { data: [{ id: "lead-1" }] as { id: string }[] | null, error: null as null | { message: string } },
  updates: [] as { values: Record<string, unknown>; filters: [string, unknown][] }[], log: vi.fn(), success: vi.fn(), error: vi.fn(),
}));
vi.mock("@/contexts/AuthContext", () => ({ useAuth: () => ({ user: { id: "cs-1", email: "cs@example.invalid" }, role: state.role, profile: { full_name: "Sam CS" } }) }));
vi.mock("@/lib/activity", () => ({ logActivity: state.log }));
vi.mock("sonner", () => ({ toast: { success: state.success, error: state.error } }));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: { from: () => ({ update: (values: Record<string, unknown>) => {
    const call = { values, filters: [] as [string, unknown][] };
    state.updates.push(call);
    const chain = { eq: (column: string, value: unknown) => { call.filters.push([column, value]); return chain; }, select: () => Promise.resolve(state.result) };
    return chain;
  } }) },
}));
import QuoteApprovedButton from "./QuoteApprovedButton";

const lead = { id: "lead-1", job_id: "LD-SYN1", customer_name: "Jane Sample", status: "post_visit_quote_sent_waiting" as const };
const approve = () => {
  fireEvent.click(screen.getByRole("button", { name: "Quote Approved" }));
  return screen.getByRole("button", { name: "Yes, quote approved" });
};
beforeEach(() => {
  state.role = "customer_service"; state.result = { data: [{ id: "lead-1" }], error: null }; state.updates = [];
  for (const mock of [state.log, state.success, state.error]) mock.mockReset();
});
afterEach(cleanup);

it.each(["admin", "cs_admin", "customer_service"])("%s approves: moves only a lead still waiting, keeps its schedule, and logs it", async (role) => {
  state.role = role;
  const onApproved = vi.fn();
  render(<QuoteApprovedButton lead={lead} onApproved={onApproved} />);
  fireEvent.click(approve());
  await waitFor(() => expect(onApproved).toHaveBeenCalledWith("quote_approved_awaiting"));
  expect(state.updates).toHaveLength(1);
  expect(state.updates[0].filters).toEqual([["id", "lead-1"], ["status", "post_visit_quote_sent_waiting"]]);
  expect(state.updates[0].values).toMatchObject({ status: "quote_approved_awaiting", last_edited_by: "cs-1", last_edited_by_name: "Sam CS" });
  expect(Object.keys(state.updates[0].values).filter((key) => key.includes("schedule"))).toEqual([]);
  expect(state.log).toHaveBeenCalledWith("cs-1", "status_changed", "lead", "lead-1", expect.objectContaining({ status_from: "post_visit_quote_sent_waiting", status_to: "quote_approved_awaiting" }));
});

it.each(["processor", "opr", "opr_admin"])("%s does not get the button", (role) => {
  state.role = role;
  const { container } = render(<QuoteApprovedButton lead={lead} onApproved={vi.fn()} />);
  expect(container).toBeEmptyDOMElement();
});

it.each(["quote_sent_waiting", "quote_approved_awaiting", "scheduled", "paid"] as const)("is not offered on a %s lead", (status) => {
  const { container } = render(<QuoteApprovedButton lead={{ ...lead, status }} onApproved={vi.fn()} />);
  expect(container).toBeEmptyDOMElement();
});

it("a double click saves once", async () => {
  const onApproved = vi.fn();
  render(<QuoteApprovedButton lead={lead} onApproved={onApproved} />);
  const confirm = approve();
  fireEvent.click(confirm); fireEvent.click(confirm);
  await waitFor(() => expect(onApproved).toHaveBeenCalledOnce());
  expect(state.updates).toHaveLength(1);
});

it.each([
  ["the lead already moved on", { data: [], error: null }, /already moved on/],
  ["the save fails", { data: null, error: { message: "boom" } }, /was not saved/],
])("reports it and changes nothing when %s", async (_label, result, message) => {
  state.result = result;
  const onApproved = vi.fn();
  render(<QuoteApprovedButton lead={lead} onApproved={onApproved} />);
  fireEvent.click(approve());
  await waitFor(() => expect(state.error).toHaveBeenCalledWith(expect.stringMatching(message)));
  expect(onApproved).not.toHaveBeenCalled();
  expect(state.log).not.toHaveBeenCalled();
});

it("a failed activity log does not report the saved approval as failed", async () => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
  state.log.mockRejectedValue(new Error("log down"));
  const onApproved = vi.fn();
  render(<QuoteApprovedButton lead={lead} onApproved={onApproved} />);
  fireEvent.click(approve());
  await waitFor(() => expect(onApproved).toHaveBeenCalledOnce());
  expect(state.error).not.toHaveBeenCalled();
});
