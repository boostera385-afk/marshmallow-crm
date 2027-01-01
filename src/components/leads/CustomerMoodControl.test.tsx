import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { usePrefetchCustomerMoods } from "@/hooks/useCustomerMood";
import { CustomerMoodControl } from "./CustomerMoodControl";

type Listener = { filter?: string; send: (payload: unknown) => void };
const state = vi.hoisted(() => ({
  role: "admin", allowed: true, rows: [] as unknown[], readError: null as unknown,
  reads: [] as string[][], rpc: vi.fn(), listeners: new Set<Listener>(), toast: { success: vi.fn(), error: vi.fn() },
}));
vi.mock("@/contexts/AuthContext", () => ({ useAuth: () => ({ user: { id: "u1" }, role: state.role, canAccess: (item: string) => item === "customer_mood" && state.allowed }) }));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    rpc: state.rpc,
    from: (table: string) => ({
      select: () => ({
        in: async (_: string, ids: string[]) => { state.reads.push(ids); return { data: state.readError ? null : state.rows, error: state.readError }; },
        eq: () => ({ maybeSingle: async () => ({ data: table === "profiles_public" ? { full_name: "Synthetic Admin" } : null, error: null }) }),
      }),
    }),
  },
}));
vi.mock("@/lib/realtime", () => ({
  subscribeToTableChanges: (_: string, send: Listener["send"], options: { filter?: string } = {}) => {
    const listener = { send, filter: options.filter };
    state.listeners.add(listener);
    return () => state.listeners.delete(listener);
  },
}));
vi.mock("sonner", () => ({ toast: state.toast }));

const now = () => new Date().toISOString();
const row = (over: Record<string, unknown> = {}) => ({ lead_id: "l1", mood: "angry", source: "ai", quote: "Third time!", message_at: now(), set_by: null, updated_at: now(), ...over });
const wrap = (ui: JSX.Element) => render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>{ui}</QueryClientProvider>);
const chip = (name: RegExp | string) => screen.findByRole("button", { name });
const openMenu = async (name: RegExp) => fireEvent.keyDown(await chip(name), { key: "Enter" });
const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });

beforeEach(() => {
  Object.assign(state, { role: "admin", allowed: true, rows: [row()], readError: null, reads: [] });
  state.listeners.clear(); state.rpc.mockReset(); state.toast.success.mockReset(); state.toast.error.mockReset();
});
afterEach(cleanup);

describe("CustomerMoodControl", () => {
  it.each([["calm", "Calm"], ["angry", "Angry"], ["hurry", "In a hurry"], ["casual", "Casual"], ["confused", "Confused"]])("shows %s as a sign with its name", async (mood, label) => {
    state.rows = [row({ mood })];
    wrap(<CustomerMoodControl leadId="l1" />);
    const button = await chip(`Customer mood: ${label}`);
    expect(button).toHaveTextContent(label);
    expect(button.querySelector(`[data-mood="${mood}"]`)).toHaveClass("mood-sign");
  });

  it("shows the customer's words and where the mood came from", async () => {
    wrap(<CustomerMoodControl leadId="l1" />);
    await openMenu(/Angry/);
    expect(await screen.findByText("“Third time!”")).toBeInTheDocument();
    expect(screen.getByText(/AI, from the customer's text/)).toBeInTheDocument();
  });

  it("fades and stills a mood older than 7 days", async () => {
    state.rows = [row({ message_at: new Date(Date.now() - 8 * 86_400_000).toISOString() })];
    wrap(<CustomerMoodControl leadId="l1" />);
    const button = await chip("Last known mood: Angry");
    expect(button).toHaveClass("opacity-60");
    expect(button.querySelector("[data-mood]")).not.toHaveClass("mood-sign");
  });

  it("asks for and shows nothing without the permission", async () => {
    state.allowed = false;
    wrap(<CustomerMoodControl leadId="l1" offerWhenEmpty />);
    await settle();
    expect(screen.queryByRole("button")).toBeNull();
    expect(state.reads).toEqual([]);
    expect(state.listeners.size).toBe(0);
  });

  it("shows nothing when the read fails", async () => {
    state.readError = { message: "missing table" };
    wrap(<CustomerMoodControl leadId="l1" offerWhenEmpty />);
    await settle();
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("lets a granted CS user look but not change", async () => {
    state.role = "customer_service";
    wrap(<CustomerMoodControl leadId="l1" />);
    await openMenu(/Angry/);
    expect(await screen.findByText("“Third time!”")).toBeInTheDocument();
    expect(screen.queryByRole("menuitem")).toBeNull();
  });

  it("offers Set mood on the lead page to CS Admin, never on a card or to CS", async () => {
    state.rows = []; state.role = "cs_admin";
    const view = wrap(<CustomerMoodControl leadId="l1" offerWhenEmpty />);
    expect(await chip("No clear customer mood yet")).toHaveTextContent("Set mood");
    view.unmount();
    wrap(<CustomerMoodControl leadId="l1" />);
    await settle();
    expect(screen.queryByRole("button")).toBeNull();
    cleanup();
    state.role = "customer_service";
    wrap(<CustomerMoodControl leadId="l1" offerWhenEmpty />);
    await settle();
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("saves a mood by hand, names who set it and offers Use AI again", async () => {
    state.rpc.mockResolvedValue({ data: row({ mood: "calm", source: "manual", quote: null, message_at: null, set_by: "u1", updated_at: new Date(Date.now() + 1000).toISOString() }), error: null });
    wrap(<CustomerMoodControl leadId="l1" />);
    await openMenu(/Angry/);
    expect(screen.queryByRole("menuitem", { name: /Use AI again/ })).toBeNull();
    fireEvent.click(await screen.findByRole("menuitem", { name: "Calm" }));
    expect(await chip("Customer mood: Calm, set by hand")).toBeInTheDocument();
    expect(state.rpc).toHaveBeenCalledWith("set_customer_mood", { p_lead_id: "l1", p_mood: "calm" });
    await openMenu(/Calm/);
    expect(await screen.findByText(/Set by Synthetic Admin/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("menuitem", { name: /Use AI again/ }));
    await waitFor(() => expect(state.rpc).toHaveBeenLastCalledWith("set_customer_mood", { p_lead_id: "l1", p_mood: null }));
  });

  it("keeps the old mood and says so when saving is refused", async () => {
    state.rpc.mockResolvedValue({ data: null, error: { code: "42501", message: "You cannot change this lead." } });
    wrap(<CustomerMoodControl leadId="l1" />);
    await openMenu(/Angry/);
    fireEvent.click(await screen.findByRole("menuitem", { name: "Calm" }));
    await waitFor(() => expect(state.toast.error).toHaveBeenCalledWith("You cannot change this lead."));
    expect(await chip(/Customer mood: Angry/)).toBeInTheDocument();
  });
});

function List({ ids }: { ids: string[] }) {
  usePrefetchCustomerMoods(ids);
  return <>{ids.map((id) => <div key={id} data-testid={id}><CustomerMoodControl leadId={id} prefetched /></div>)}</>;
}

describe("a page of leads", () => {
  it("loads every mood in one request with one live subscription, and cleans up", async () => {
    const view = wrap(<List ids={["l1", "l2", "l3"]} />);
    await chip("Customer mood: Angry");
    expect(state.reads).toEqual([["l1", "l2", "l3"]]);
    expect(state.listeners.size).toBe(1);
    expect(screen.getByTestId("l2")).toBeEmptyDOMElement();
    view.unmount();
    expect(state.listeners.size).toBe(0);
  });

  it("follows live changes and ignores one that arrives out of order", async () => {
    wrap(<List ids={["l1", "l2"]} />);
    await chip("Customer mood: Angry");
    const send = (payload: unknown) => act(() => { state.listeners.forEach((l) => l.send({ new: payload })); });
    const later = (ms: number) => new Date(Date.now() + ms).toISOString();
    send(row({ lead_id: "l2", mood: "hurry" }));
    expect(await screen.findByText("In a hurry")).toBeInTheDocument();
    send(row({ mood: "calm", updated_at: later(5000) }));
    expect(await screen.findByText("Calm")).toBeInTheDocument();
    send(row({ mood: "angry", updated_at: later(1000) }));
    send(row({ mood: "nonsense", updated_at: later(9000) }));
    await settle();
    expect(screen.getByText("Calm")).toBeInTheDocument();
    send(row({ mood: null, updated_at: later(10_000) }));
    await waitFor(() => expect(screen.getByTestId("l1")).toBeEmptyDOMElement());
  });

  it.each([["there are no leads", [], true], ["the user may not see moods", ["l1"], false]])("asks for nothing when %s", async (_, ids, allowed) => {
    state.allowed = allowed as boolean;
    wrap(<List ids={ids as string[]} />);
    await settle();
    expect(state.reads).toEqual([]);
    expect(state.listeners.size).toBe(0);
  });
});
