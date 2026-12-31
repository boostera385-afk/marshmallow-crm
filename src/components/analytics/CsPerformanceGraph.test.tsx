import type { ReactNode } from "react";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CsPerformanceGraphView } from "./CsPerformanceGraph";
import type { CsTrendRow } from "@/lib/cs-performance-trend";

vi.mock("@/contexts/AuthContext", () => ({ useAuth: () => ({ user: { id: "me" } }) }));
vi.mock("@/integrations/supabase/client", () => ({ supabase: { rpc: vi.fn() } }));
vi.mock("recharts", () => ({
  ResponsiveContainer: ({ children }: { children: ReactNode }) => <>{children}</>,
  LineChart: ({ children }: { children: ReactNode }) => <div data-testid="chart">{children}</div>,
  Line: ({ name, stroke }: { name: string; stroke: string }) => <span data-testid="line" data-stroke={stroke}>{name}</span>,
  CartesianGrid: () => null, Tooltip: () => null, XAxis: () => null, YAxis: () => null,
}));
afterEach(cleanup);

const now = new Date(2026, 11, 31);
const row = (name: string, month: string, totalAdded: number, completed: number, cancelled = 0): CsTrendRow =>
  ({ id: `id-${name}`, name, role: "CS", month, totalAdded, engaged: totalAdded, scheduled: completed, completed, cancelled });
const rows = [
  row("Umair", "2026-10", 100, 10, 5), row("Umair", "2026-11", 100, 14, 9), row("Umair", "2026-12", 100, 12),
  row("Hassan", "2026-11", 200, 8), row("Admin", "2026-12", 9, 4), row("Old", "2026-02", 50, 5),
];
const mount = () => render(<CsPerformanceGraphView rows={rows} now={now} teamWide />);
const teamLines = () => within(screen.getAllByTestId("chart")[0]).getAllByTestId("line").map((l) => l.textContent);
const ranking = () => within(screen.getByRole("heading", { name: /^Ranking/ }).closest("div")!.parentElement!).getAllByRole("listitem").map((li) => li.textContent);

describe("CsPerformanceGraphView", () => {
  it("draws people from the period, ranks them and puts low samples last", () => {
    mount();
    expect(teamLines()).toEqual(["Team average", "Umair", "Hassan", "Admin"]);
    expect(ranking()).toEqual(["Umair12.0%", "Hassan4.0%", "Adminonly 9 leads44.4%"]);
  });

  it("hides a line without recolouring the others or changing the ranking", () => {
    mount();
    const stroke = (name: string) => screen.getAllByTestId("line").find((l) => l.textContent === name)!.dataset.stroke;
    const before = stroke("Hassan");
    fireEvent.click(within(screen.getByRole("group", { name: "Show or hide team members" })).getByRole("button", { name: "Umair" }));
    expect(teamLines()).toEqual(["Team average", "Hassan", "Admin"]);
    expect(stroke("Hassan")).toBe(before);
    expect(ranking()).toHaveLength(3);
  });

  it("shows the chosen person's totals and change between finished months", () => {
    mount();
    expect(screen.getByText(/in November vs October \(10.0% → 14.0%\)/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("radio", { name: "Cancelled" }));
    // More cancellations is shown as bad.
    expect(screen.getByText("Up 4")).toHaveClass("text-red-700");
    fireEvent.click(screen.getByRole("button", { name: /^Admin.*only|^Admin\s*0/ }));
    const totals = screen.getByLabelText("Admin totals");
    expect(totals).toHaveTextContent("44.4%");
    expect(totals).toHaveTextContent("Too few leads to judge");
  });

  it("offers the same numbers as a table, with gaps and low samples marked", () => {
    mount();
    fireEvent.click(screen.getByRole("radio", { name: "3 months" }));
    fireEvent.click(screen.getByRole("button", { name: "View as table" }));
    const cells = within(screen.getByRole("table")).getAllByRole("row").map((r) => [...r.children].map((c) => c.textContent));
    expect(cells).toEqual([
      ["Team member", "Oct 2026", "Nov 2026", "Dec 2026 (so far)"],
      ["Umair", "10.0%", "14.0%", "12.0%"], ["Hassan", "—", "4.0%", "—"], ["Admin", "—", "—", "44.4%*"],
      ["Team average", "10.0%", "7.3%", "14.7%"],
    ]);
  });

  it("includes earlier members in 12 months and explains an empty period", () => {
    mount();
    fireEvent.click(screen.getByRole("radio", { name: "12 months" }));
    expect(teamLines()).toContain("Old");
    cleanup();
    render(<CsPerformanceGraphView rows={[]} now={now} teamWide={false} />);
    expect(screen.getByText(/No leads added by CS or CS Admin in the last 6 months/)).toBeInTheDocument();
  });
});
