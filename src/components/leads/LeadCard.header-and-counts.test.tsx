import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { expect, it, vi } from "vitest";
import type { Lead } from "@/lib/constants";
import { statusTone } from "@/lib/status-colors";
import LeadCard from "./LeadCard";

const copy = vi.hoisted(() => vi.fn().mockResolvedValue(undefined));
vi.mock("@/lib/lead-copy", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/lead-copy")>()),
  copyTextToClipboard: copy,
}));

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
  return { useAuth: () => ({ user, role: "customer_service", profile, canAccess: () => true }) };
});
vi.mock("@/hooks/useQuoAttention", () => ({ useQuoAttention: () => ({ needsAttention: false }) }));
vi.mock("@/hooks/useIsLastMessageFromCustomer", () => ({ useIsLastMessageFromCustomer: () => ({ isFromCustomer: false }) }));

function renderCard(props: { initialCsCount?: number } = {}, status = "urgent_job") {
  const lead = {
    id: "lead-1", job_id: "LD-TEST01", status, customer_name: "Synthetic Customer",
    customer_phone: "+15555550100", service_type: "Lights service", address: "1 Test St, Testville, CA 90000",
    created_by: "cs-creator", created_at: "2026-11-26T00:00:00Z", updated_at: "2026-11-29T00:00:00Z",
  } as unknown as Lead;
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter><LeadCard lead={lead} profiles={{}} onRefresh={() => {}} firstContactPrefetched {...props} /></MemoryRouter>
    </QueryClientProvider>,
  );
}

it("copies the lead's ID from the lead card", async () => {
  renderCard();
  fireEvent.click(screen.getByRole("button", { name: "Copy Lead ID" }));
  await waitFor(() => expect(copy).toHaveBeenCalledWith("LD-TEST01"));
});

it("shows the number of CS notes on the CS button, and no number when there are none", () => {
  const withNotes = renderCard({ initialCsCount: 3 });
  expect(screen.getByTitle("CS Notes — 3 notes")).toHaveTextContent("CS3 notes");
  withNotes.unmount();
  renderCard({ initialCsCount: 0 });
  expect(screen.getByTitle("CS Notes")).toHaveTextContent(/^CS$/);
});

it.each(["urgent_job", "scheduled", "cancelled"])("draws the top line in the %s status colour", (status) => {
  renderCard({}, status);
  expect(screen.getByTestId("lead-status-line")).toHaveClass(...statusTone(status).line.split(" "));
});
