import { cleanup, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { format } from "date-fns";
import { afterEach, describe, expect, it, vi } from "vitest";
import SchedulePage from "./SchedulePage";
import { statusTone } from "@/lib/status-colors";

/**
 * The Schedule timeline colours each job block by its lead status, from the same
 * source as the status badge, card line and sidebar dot (src/lib/status-colors.ts).
 */
const today = format(new Date(), "yyyy-MM-dd");
const lead = (id: string, status: string, start: string, end: string) => ({
  id,
  job_id: `J-${id}`,
  customer_name: `Customer ${id}`,
  customer_phone: "5550000000",
  address: "1 Synthetic St",
  service_type: "Repair",
  status,
  scheduled_date: today,
  scheduled_time_start: start,
  scheduled_time_end: end,
  assigned_cs: null,
  created_by: "user-1",
  tech_name: null,
  tech_number: null,
  number_name: null,
});

const rows = vi.hoisted(() => ({ leads: [] as Record<string, unknown>[] }));

vi.mock("@/integrations/supabase/client", () => {
  const from = (table: string) => {
    const proxy: unknown = new Proxy(function noop() {}, {
      get(_target, prop) {
        if (prop === "then")
          return (resolve: (v: unknown) => unknown) =>
            Promise.resolve({
              data: table === "leads" ? rows.leads : [{ id: "user-1", full_name: "Synthetic User" }],
              error: null,
            }).then(resolve);
        return () => proxy;
      },
    });
    return proxy;
  };
  return { supabase: { from } };
});
vi.mock("@/lib/realtime", () => ({ subscribeToLeadChanges: () => () => {} }));
vi.mock("@/contexts/AuthContext", () => ({ useAuth: () => ({ role: "admin" }) }));
vi.mock("@/hooks/useAllowedStatuses", () => {
  const value = { filterLeads: <T,>(r: T[]) => r };
  return { useAllowedStatuses: () => value };
});

afterEach(() => {
  cleanup();
  rows.leads = [];
});

const blockFor = async (name: string) => {
  const label = await screen.findByText(name);
  return label.closest("[data-status]") as HTMLElement;
};

describe("Schedule timeline status colours", () => {
  it("colours each job block with its status colour, not a default blue", async () => {
    rows.leads = [
      lead("a", "scheduled", "07:00", "09:00"),
      lead("b", "job_in_progress", "09:00", "11:00"),
      lead("c", "needs_reschedule", "11:00", "12:00"),
      lead("d", "cancelled", "13:00", "14:00"),
      lead("e", "waiting_customer_response", "15:00", "16:00"),
    ];
    render(
      <MemoryRouter>
        <SchedulePage />
      </MemoryRouter>,
    );

    const expected: Record<string, string> = {
      "Customer a": "scheduled",
      "Customer b": "job_in_progress",
      "Customer c": "needs_reschedule",
      "Customer d": "cancelled",
      "Customer e": "waiting_customer_response",
    };
    for (const [name, status] of Object.entries(expected)) {
      const block = await blockFor(name);
      expect(block.dataset.status).toBe(status);
      for (const cls of statusTone(status).block.split(" ")) expect(block.className, name).toContain(cls);
    }

    // Cancelled now matches the grey used everywhere else (it used to be yellow here).
    expect((await blockFor("Customer d")).className).toContain("from-gray-500");
    expect((await blockFor("Customer a")).className).not.toContain("from-blue-500");
    // Light tones keep dark text so the job stays readable.
    expect((await blockFor("Customer e")).className).toContain("text-yellow-950");
    expect((await blockFor("Customer e")).className).not.toContain("text-white");
  });

  it("falls back to grey for a status this build does not know", async () => {
    rows.leads = [lead("z", "from_a_newer_build", "08:00", "10:00")];
    render(
      <MemoryRouter>
        <SchedulePage />
      </MemoryRouter>,
    );
    expect((await blockFor("Customer z")).className).toContain(statusTone("cancelled").block);
  });
});
