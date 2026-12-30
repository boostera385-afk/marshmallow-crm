import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ role: "customer_service" as string, fetch: vi.fn(), prompt: vi.fn() }));
vi.mock("@/integrations/supabase/client", () => ({ supabase: {} }));
vi.mock("@/contexts/AuthContext", () => ({ useAuth: () => ({ user: { id: "cs-1" }, role: state.role }) }));
vi.mock("@/lib/new-schedule-note", async (original) => ({ ...(await original<object>()), fetchNewScheduleNote: state.fetch }));
vi.mock("@/lib/schedule-requirement", async (original) => ({ ...(await original<object>()), requestScheduleRequirementPrompt: state.prompt }));
import NewScheduleTag from "./NewScheduleTag";

const manual = {
  source: "person", set_by_name: "Sam CS", set_at: "2026-12-30T15:00:00Z", requirement_at_set: null, note: "Works nights", note_by_name: "Sam CS",
  note_at: "2026-12-30T15:01:00Z", customer_quote: null, customer_quote_at: null, requested_schedule: null,
};
const ai = { ...manual, source: "ai", set_by_name: null, note: null, note_by_name: null, note_at: null, customer_quote: "How about Saturday 9 to 11?", customer_quote_at: "2026-12-30T14:58:00Z", requested_schedule: "Saturday, 9-11 AM" };
const lead = { id: "lead-1", customer_name: "Jane Sample", customer_schedule_requirements: "Sat 01/02 9am-11am", scheduled_date: null, scheduled_time_start: null, scheduled_time_end: null };
const show = (props: Partial<typeof lead> & { scheduled_date?: string | null; scheduled_time_start?: string | null } = {}) => render(
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retryDelay: 0 } } })}><NewScheduleTag lead={{ ...lead, ...props } as never} /></QueryClientProvider>);
const tag = () => screen.getByRole("button", { name: "Customer Require New Schedule. Show schedule notes" });
beforeEach(() => { state.role = "customer_service"; state.fetch.mockReset().mockResolvedValue(manual); state.prompt.mockReset(); });
afterEach(cleanup);

it("reads nothing until opened; hover shows the wanted schedule, who set it, when, and the note", async () => {
  show({ scheduled_date: "2027-01-01", scheduled_time_start: "13:30:00" });
  expect(state.fetch).not.toHaveBeenCalled();
  fireEvent.mouseEnter(tag());
  const card = await screen.findByRole("dialog", { name: "New schedule notes" });
  await waitFor(() => expect(card).toHaveTextContent(/Set bySam CS · .*2026/));
  expect(card).toHaveTextContent("New schedule wantedSat 01/02 9am-11am");
  expect(card).toHaveTextContent("NoteWorks nights");
  expect(card).toHaveTextContent("Current scheduleFri, Jan 1, 2027 · 1:30 PM");
  expect(card).not.toHaveTextContent("AI read");
  fireEvent.mouseLeave(tag());
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(state.fetch).toHaveBeenCalledOnce();
});

it("AI tag: shows the day and time the AI read and the customer's words, without presenting it as saved", async () => {
  state.fetch.mockResolvedValue(ai);
  show({ customer_schedule_requirements: null as never });
  fireEvent.click(tag());
  const card = await screen.findByRole("dialog");
  await waitFor(() => expect(card).toHaveTextContent("AI readSaturday, 9-11 AM"));
  expect(card).toHaveTextContent("New schedule wantedNot added yet");
  expect(card).toHaveTextContent(/Set byAI · /);
  expect(card).toHaveTextContent("Customer saidHow about Saturday 9 to 11?");
});

it("AI tag with no clear day or time says so", async () => {
  state.fetch.mockResolvedValue({ ...ai, requested_schedule: null });
  show();
  fireEvent.click(tag());
  expect(await screen.findByText("Day and time not stated")).toBeInTheDocument();
});

it("warns when the requirement is unchanged since before the tag", async () => {
  state.fetch.mockResolvedValue({ ...manual, requirement_at_set: "Sat 01/02 9am-11am" });
  show();
  fireEvent.click(tag());
  expect(await screen.findByText(/Saved before this tag was set/)).toBeInTheDocument();
});

it("explains a tag set before notes existed, and offers the schedule without a note", async () => {
  state.fetch.mockResolvedValue(null);
  show();
  fireEvent.click(tag());
  expect(await screen.findByText(/Set before this update/)).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Edit date and time" }));
  expect(state.prompt).toHaveBeenCalledWith(expect.objectContaining({ leadId: "lead-1", withoutNote: true }));
});

it("a failed read keeps the saved schedule visible and does not offer editing over an unseen note", async () => {
  state.fetch.mockRejectedValue(new Error("down"));
  show();
  fireEvent.click(tag());
  expect(await screen.findByText(/unavailable right now/)).toBeInTheDocument();
  expect(screen.getByText("Sat 01/02 9am-11am")).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: /^Edit/ })).toBeNull();
});

it.each([["customer_service", true], ["cs_admin", true], ["admin", true], ["processor", false]])("%s can edit from the card: %s", async (role, allowed) => {
  state.role = role;
  show();
  fireEvent.click(tag());
  await screen.findByText("Works nights");
  const edit = screen.queryByRole("button", { name: "Edit date, time or note" });
  expect(Boolean(edit)).toBe(allowed);
  if (edit) {
    fireEvent.click(edit);
    expect(state.prompt).toHaveBeenCalledWith(expect.objectContaining({ source: "manual", initialNote: "Works nights", withoutNote: false }));
  }
});

it("shows each saved date on its own line and a repeated date once", async () => {
  show({ customer_schedule_requirements: "December 31, 2026\nDecember 31, 2026\nJanuary 2, 2027 at 09:00 AM" });
  fireEvent.click(tag());
  await screen.findByRole("dialog");
  expect(screen.getAllByText("December 31, 2026")).toHaveLength(1);
  expect(screen.getByText("January 2, 2027 at 09:00 AM")).toBeInTheDocument();
});
