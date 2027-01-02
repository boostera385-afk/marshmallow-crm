import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import TechnicianDelayAlertButton from "./TechnicianDelayAlertButton";

const state = vi.hoisted(() => ({ role: "admin", open: [] as unknown[], history: [] as unknown[], rpc: vi.fn(), listeners: new Set<(p: unknown) => void>(), toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock("@/contexts/AuthContext", () => ({ useAuth: () => ({ role: state.role }) }));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: { rpc: state.rpc, from: () => ({ select: () => ({ eq: () => ({ order: () => ({ limit: async () => ({ data: state.history, error: null }) }) }) }) }) },
}));
vi.mock("@/lib/realtime", () => ({ subscribeToTableChanges: (_: string, fn: (p: unknown) => void) => { state.listeners.add(fn); return () => state.listeners.delete(fn); } }));
vi.mock("sonner", () => ({ toast: state.toast }));

const alert = (over = {}) => ({ id: "a1", lead_id: "l1", status: "delivered", reason: "late", quote: "Still waiting", complaint_count: 2, tech_name: "Sam", complaint_at: "2027-01-02T15:00:00Z", sent_at: "2027-01-02T15:00:12Z", delivered_at: "2027-01-02T15:00:15Z", updated_at: "2027-01-02T15:00:15Z", ...over });
const view = (props = {}) => render(<QueryClientProvider client={new QueryClient()}><TechnicianDelayAlertButton leadId="l1" status="scheduled" techName="Sam" techNumber="5550300001" {...props} /></QueryClientProvider>);
const button = (name: RegExp | string) => screen.findByRole("button", { name });
const settle = () => act(async () => { await new Promise((done) => setTimeout(done, 50)); });
const calls = (name: string) => state.rpc.mock.calls.filter(([fn]) => fn === name);

beforeEach(() => {
  Object.assign(state, { role: "admin", open: [], history: [] });
  state.listeners.clear(); state.toast.success.mockReset(); state.toast.error.mockReset();
  state.rpc.mockReset().mockImplementation(async (name: string) => ({ data: name === "get_technician_delay_alerts" ? state.open : {}, error: null }));
});
afterEach(cleanup);

describe("TechnicianDelayAlertButton", () => {
  it("turns on live when the customer complains", async () => {
    view();
    expect(await button("Technician Delay Alert")).toHaveAttribute("aria-pressed", "false");
    state.open = [alert({ status: "sent" })];
    act(() => state.listeners.forEach((fn) => fn({ new: { lead_id: "l1" } })));
    expect(await button("Technician Delay Alert: Sent")).toHaveAttribute("aria-pressed", "true");
  });
  it("shows the customer's words, how fast it was sent and the delivery", async () => {
    state.open = [alert()];
    view();
    fireEvent.click(await button(/Delivered/));
    expect(await screen.findByText("“Still waiting”")).toBeInTheDocument();
    expect(screen.getByText(/12 seconds later/)).toBeInTheDocument();
    expect(screen.getByText(/2 times/)).toBeInTheDocument();
  });
  it("sends by hand for this job", async () => {
    view();
    fireEvent.click(await button("Technician Delay Alert"));
    fireEvent.click(await button("Text Sam now"));
    await waitFor(() => expect(state.toast.success).toHaveBeenCalled());
    expect(calls("send_technician_delay_alert")).toEqual([["send_technician_delay_alert", { p_lead_id: "l1" }]]);
  });
  it("shows the server's reason when a text is refused, and hides technical errors", async () => {
    for (const [code, message, shown] of [["22023", "Already texted in the last hour.", "Already texted in the last hour."], ["XX000", "relation secret", "Could not send the alert. Try again."]]) {
      state.rpc.mockImplementation(async (name: string) => (name === "send_technician_delay_alert" ? { data: null, error: { code, message } } : { data: [], error: null }));
      view();
      fireEvent.click(await button("Technician Delay Alert"));
      fireEvent.click(await button("Text Sam now"));
      await waitFor(() => expect(state.toast.error).toHaveBeenCalledWith(shown));
      cleanup();
    }
  });
  it("resolves the open alert", async () => {
    state.open = [alert()];
    view();
    fireEvent.click(await button(/Delivered/));
    fireEvent.click(await button("Resolve"));
    await waitFor(() => expect(calls("resolve_technician_delay_alert")[0][1]).toEqual({ p_alert_id: "a1" }));
  });
  it("cannot be sent without a technician phone", async () => {
    view({ techNumber: null });
    fireEvent.click(await button("Technician Delay Alert"));
    expect(await button("Text Sam now")).toBeDisabled();
  });
  it("gives CS Admin only the sign, without a button, details or live rows", async () => {
    state.role = "cs_admin";
    state.open = [{ id: "a1", lead_id: "l1", complaint_at: null, updated_at: "" }];
    view();
    expect(await screen.findByText("Technician Delay Alert on")).toBeInTheDocument();
    expect(screen.queryByRole("button")).toBeNull();
    expect(state.listeners.size).toBe(0);
  });
  it.each([["customer_service", "scheduled"], ["opr", "scheduled"], ["admin", "paid"]])("asks for and shows nothing for %s on a %s job", async (role, status) => {
    state.role = role;
    const { container } = view({ status });
    await settle();
    expect(state.rpc).not.toHaveBeenCalled();
    expect(container).toBeEmptyDOMElement();
  });
  it("stays hidden when the database update is missing", async () => {
    state.rpc.mockResolvedValue({ data: null, error: { code: "PGRST202", message: "missing" } });
    const { container } = view();
    await settle();
    expect(container).toBeEmptyDOMElement();
  });
  it("loads a whole list of cards with one request", async () => {
    render(<QueryClientProvider client={new QueryClient()}>{["l1", "l2", "l3"].map((id) => <TechnicianDelayAlertButton key={id} leadId={id} status="scheduled" />)}</QueryClientProvider>);
    await waitFor(() => expect(screen.getAllByRole("button")).toHaveLength(3));
    expect(calls("get_technician_delay_alerts")).toEqual([["get_technician_delay_alerts", { p_lead_ids: ["l1", "l2", "l3"] }]]);
  });
});
