import { cleanup, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Lead } from "@/lib/constants";
import LeadCard from "./LeadCard";

const state = vi.hoisted(() => ({ role: "processor" }));
vi.mock("@/integrations/supabase/client", () => {
  const builder = () => {
    const proxy: unknown = new Proxy(function noop() {}, {
      get: (_target, prop) => prop === "then"
        ? (resolve: (v: unknown) => unknown) => Promise.resolve({ data: [], error: null, count: 0 }).then(resolve)
        : () => proxy,
    });
    return proxy;
  };
  const channel = () => { const ch = { on: () => ch, subscribe: () => ch, unsubscribe: () => Promise.resolve() }; return ch; };
  return { supabase: { from: builder, rpc: builder, channel, removeChannel: () => Promise.resolve(),
    functions: { invoke: () => Promise.resolve({ data: null, error: null }) },
    storage: { from: () => ({ createSignedUrls: () => Promise.resolve({ data: [], error: null }) }) } } };
});
vi.mock("@/contexts/AuthContext", () => {
  const user = { id: "user-1", created_at: "2026-01-01T00:00:00Z" };
  const profile = { full_name: "Synthetic" };
  return { useAuth: () => ({ user, role: state.role, profile, canAccess: () => true }) };
});
vi.mock("@/hooks/useQuoAttention", () => ({ useQuoAttention: () => ({ needsAttention: false }) }));
vi.mock("@/hooks/useIsLastMessageFromCustomer", () => ({ useIsLastMessageFromCustomer: () => ({ isFromCustomer: false }) }));

function renderCard(fields: Record<string, unknown>, role = "processor") {
  state.role = role;
  const lead = { id: "lead-1", job_id: "LD-1", customer_name: "Synthetic Customer", customer_phone: "+15555550100",
    service_type: "Lights", address: "1 Test St", created_at: "2026-11-26T00:00:00Z", updated_at: "2026-11-29T00:00:00Z", ...fields } as unknown as Lead;
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    <MemoryRouter><LeadCard lead={lead} profiles={{}} onRefresh={() => {}} firstContactPrefetched /></MemoryRouter>
  </QueryClientProvider>);
}
afterEach(cleanup);

describe("payment on the lead card", () => {
  it.each(["paid", "partial_paid"])("shows amount and method on a %s lead without hovering", (status) => {
    renderCard({ status, payment_amount: 350, payment_method: "venmo", amount: 1 });
    expect(screen.getByRole("img", { name: "Payment $350.00, Venmo" })).toHaveTextContent("$350.00");
  });
  it("still shows an older amount with no method", () => {
    renderCard({ status: "paid", payment_amount: 90 });
    expect(screen.getByRole("img", { name: "Payment $90.00, method not recorded" })).toBeInTheDocument();
  });
  it("never presents a quote as a payment", () => {
    renderCard({ status: "paid", quote: "$500", payment_amount: null });
    expect(screen.queryByRole("img", { name: /^Payment \$/ })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Quote: $500" })).toBeInTheDocument();
  });
  it("shows nothing before the payment is approved", () => {
    renderCard({ status: "payment_requested", payment_amount: 350, payment_method: "zelle" });
    expect(screen.queryByRole("img", { name: /^Payment \$/ })).not.toBeInTheDocument();
  });
  it.each(["opr", "opr_admin"])("hides payment details from %s", (role) => {
    renderCard({ status: "paid", payment_amount: 350, payment_method: "zelle" }, role);
    expect(screen.queryByText("$350.00")).not.toBeInTheDocument();
  });
});

describe("Customer # on the lead card", () => {
  const sent = { date: "2026-12-28", start: "09:00", end: "11:00", at: "2026-12-26T10:00:00Z", by_name: "P" };
  const lead = { status: "scheduled", tech_number: "5550100001", tech_series_number: 5, tech_message_schedule: sent,
    scheduled_date: "2026-12-28", scheduled_time_start: "09:00:00", scheduled_time_end: "11:00:00" };
  it("shows the number, and no warning while the schedule matches", () => {
    renderCard(lead);
    expect(screen.getByTitle("This job's number in the technician's chat")).toHaveTextContent("Customer #5");
    expect(screen.queryByText(/Schedule changed/)).not.toBeInTheDocument();
  });
  it("warns when the schedule changed after the message", () => {
    renderCard({ ...lead, scheduled_time_start: "13:00:00", scheduled_time_end: "15:00:00" });
    expect(screen.getByText(/Schedule changed, message the technician again/)).toBeInTheDocument();
  });
  it.each(["cs_admin", "opr"])("hides it from %s", (role) => {
    renderCard(lead, role);
    expect(screen.queryByTitle("This job's number in the technician's chat")).not.toBeInTheDocument();
  });
});
