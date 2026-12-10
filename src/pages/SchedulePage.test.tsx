import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { format } from "date-fns";
import { afterEach, describe, expect, it, vi } from "vitest";
import SchedulePage from "./SchedulePage";
import { statusTone } from "@/lib/status-colors";
import { TooltipProvider } from "@/components/ui/tooltip";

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

const rows = vi.hoisted(() => ({ leads: [] as Record<string, unknown>[], role: "admin" }));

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
vi.mock("@/contexts/AuthContext", () => ({ useAuth: () => ({ role: rows.role }) }));
vi.mock("@/hooks/useAllowedStatuses", () => {
  const value = { filterLeads: <T,>(r: T[]) => r };
  return { useAllowedStatuses: () => value };
});

afterEach(() => {
  cleanup();
  rows.leads = [];
  rows.role = "admin";
});

const renderPage = () =>
  render(
    <MemoryRouter>
      <TooltipProvider delayDuration={0}>
        <SchedulePage />
      </TooltipProvider>
    </MemoryRouter>,
  );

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
    renderPage();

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
    expect((await blockFor("Customer d")).className).toContain("bg-gray-500");
    expect((await blockFor("Customer a")).className).not.toContain("bg-blue-");
    // Solid fills in the status dot's own colour (2026-12-10): Scheduled is cyan and
    // Job in Progress sky, as on their status badges; no gradient.
    expect((await blockFor("Customer a")).className).toContain("bg-cyan-500");
    expect((await blockFor("Customer b")).className).toContain("bg-sky-500");
    for (const name of Object.keys(expected)) expect((await blockFor(name)).className, name).not.toMatch(/bg-gradient|from-/);
    // Light tones keep dark text so the job stays readable.
    expect((await blockFor("Customer e")).className).toContain("text-yellow-950");
    expect((await blockFor("Customer e")).className).not.toContain("text-white");
  });

  it("falls back to grey for a status this build does not know", async () => {
    rows.leads = [lead("z", "from_a_newer_build", "08:00", "10:00")];
    renderPage();
    expect((await blockFor("Customer z")).className).toContain(statusTone("cancelled").block);
  });
});

describe("Schedule timeline hover summary", () => {
  const withTech = () => ({
    ...lead("h", "job_in_progress", "09:00", "11:30"),
    tech_name: "Hector",
    tech_number: "9495550100",
    service_type: "Garage door repair",
  });

  it("shows a short brief of the job when a block is hovered or focused", async () => {
    rows.leads = [withTech()];
    renderPage();
    const block = await blockFor("Customer h");

    await act(async () => {
      fireEvent.focus(block);
    });
    const tip = await screen.findByRole("tooltip");
    expect(tip).toHaveTextContent("Customer h");
    expect(tip).toHaveTextContent("Job in Progress");
    expect(tip).toHaveTextContent("9:00 AM – 11:30 AM");
    expect(tip).toHaveTextContent("Garage door repair");
    expect(tip).toHaveTextContent("Hector - 9495550100");
    expect(tip).toHaveTextContent("Synthetic User");
  });

  it("hides the tech line from CS Admin, as the block itself does", async () => {
    rows.role = "cs_admin";
    rows.leads = [withTech()];
    renderPage();
    const block = await blockFor("Customer h");
    expect(within(block).queryByText(/Hector/)).toBeNull();

    await act(async () => {
      fireEvent.focus(block);
    });
    const tip = await screen.findByRole("tooltip");
    expect(tip).toHaveTextContent("Customer h");
    expect(tip).not.toHaveTextContent("Hector");
  });

  it("puts the day timeline in a drag-to-move area with earlier/later buttons", async () => {
    rows.leads = [withTech()];
    renderPage();
    const block = await blockFor("Customer h");
    expect(block.closest(".cursor-grab")).not.toBeNull();
    expect(screen.getByRole("button", { name: "Scroll timeline earlier" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Scroll timeline later" })).toBeInTheDocument();
  });

  it("opens the job details from the keyboard as well as by click", async () => {
    rows.leads = [withTech()];
    renderPage();
    const block = await blockFor("Customer h");
    expect(block).toHaveAttribute("tabindex", "0");

    fireEvent.keyDown(block, { key: "Enter" });
    expect(await screen.findByRole("dialog")).toBeInTheDocument();
  });
});
