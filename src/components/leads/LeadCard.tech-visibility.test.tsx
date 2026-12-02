import { render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AppRole } from "@/types";
import type { Lead } from "@/lib/constants";
import LeadCard from "./LeadCard";

/**
 * Regression for the 2026-12-02 check: a CS user who created a lead must still see the
 * technician's name and number after the lead was scheduled and then moved back to
 * Urgent. Tech visibility depends on the viewer's role only, never on the lead status.
 */

const state = vi.hoisted(() => ({ role: "customer_service" as string }));

vi.mock("@/integrations/supabase/client", () => {
  const builder = () => {
    const proxy: unknown = new Proxy(function noop() {}, {
      get(_target, prop) {
        if (prop === "then") return (resolve: (v: unknown) => unknown) => Promise.resolve({ data: [], error: null, count: 0 }).then(resolve);
        return () => proxy;
      },
    });
    return proxy;
  };
  const channel = () => {
    const ch = { on: () => ch, subscribe: () => ch, unsubscribe: () => Promise.resolve() };
    return ch;
  };
  return {
    supabase: {
      from: builder,
      rpc: builder,
      channel,
      removeChannel: () => Promise.resolve(),
      functions: { invoke: () => Promise.resolve({ data: null, error: null }) },
      storage: { from: () => ({ createSignedUrls: () => Promise.resolve({ data: [], error: null }) }) },
      auth: { getSession: () => Promise.resolve({ data: { session: null }, error: null }) },
    },
  };
});

vi.mock("@/contexts/AuthContext", () => {
  const user = { id: "cs-creator", created_at: "2026-01-01T00:00:00Z" };
  const profile = { full_name: "Synthetic CS" };
  return { useAuth: () => ({ user, role: state.role, profile, canAccess: () => true }) };
});

vi.mock("@/hooks/useQuoAttention", () => ({ useQuoAttention: () => ({ needsAttention: false }) }));
vi.mock("@/hooks/useIsLastMessageFromCustomer", () => ({ useIsLastMessageFromCustomer: () => ({ isFromCustomer: false }) }));

const scheduledThenUrgent = {
  id: "lead-1",
  lead_number: "LD-TEST01",
  status: "urgent",
  customer_name: "Synthetic Customer",
  customer_phone: "+15555550100",
  service_type: "Lights service",
  address: "1 Test St, Testville, CA 90000",
  created_by: "cs-creator",
  created_at: "2026-11-26T00:00:00Z",
  updated_at: "2026-11-29T00:00:00Z",
  scheduled_date: "2026-11-27",
  tech_name: "Alex",
  tech_number: "(555) 555-0199",
} as unknown as Lead;

function renderCard(role: AppRole) {
  state.role = role;
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <LeadCard lead={scheduledThenUrgent} profiles={{}} onRefresh={() => {}} firstContactPrefetched />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe("LeadCard technician visibility after scheduling and moving back to Urgent", () => {
  beforeEach(() => {
    state.role = "customer_service";
  });

  it("shows the tech name and number to the CS lead creator on an Urgent lead", () => {
    renderCard("customer_service");
    expect(screen.getByText(/Alex/)).toBeInTheDocument();
    expect(screen.getByText("(555) 555-0199")).toBeInTheDocument();
  });

  it("hides the tech name and number from CS Admin on the same lead", () => {
    renderCard("cs_admin");
    expect(screen.queryByText(/Alex/)).not.toBeInTheDocument();
    expect(screen.queryByText("(555) 555-0199")).not.toBeInTheDocument();
  });

  it("hides the tech name and number from an Operator on the same lead", () => {
    renderCard("opr");
    expect(screen.queryByText(/Alex/)).not.toBeInTheDocument();
    expect(screen.queryByText("(555) 555-0199")).not.toBeInTheDocument();
  });
});
