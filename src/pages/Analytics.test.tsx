import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TooltipProvider } from "@/components/ui/tooltip";
import Analytics from "./Analytics";

const state = vi.hoisted(() => ({
  role: "customer_service",
  grants: [] as string[],
  rpc: vi.fn(),
  from: vi.fn(),
  leads: [] as Record<string, unknown>[],
}));
vi.mock("@/contexts/AuthContext", () => ({ useAuth: () => ({ role: state.role, user: { id: "cs-user" }, canAccess: (item: string) => state.role === "admin" || state.grants.includes(item) }) }));
vi.mock("@/integrations/supabase/client", () => ({ supabase: { rpc: state.rpc, from: state.from } }));
vi.mock("@/lib/supabase-paginate", () => ({ fetchAllRows: async () => state.leads }));
vi.mock("@/lib/zipCentroids", () => ({ preloadZipDataset: async () => undefined }));
vi.mock("@/components/analytics/LeadCoverageSources", () => ({ LeadCoverageSources: () => <div data-testid="coverage-report" /> }));
vi.mock("@/components/analytics/LeadDepartmentReport", () => ({ LeadDepartmentReport: ({ startMs, endMs }: { startMs: number; endMs: number }) => <div data-testid="department-report" data-start={startMs} data-end={endMs} /> }));
vi.mock("recharts", () => ({ Bar: () => null, BarChart: () => null, CartesianGrid: () => null, Line: () => null, LineChart: () => null, Cell: () => null, ResponsiveContainer: () => null, Tooltip: () => null, XAxis: () => null, YAxis: () => null }));

const teamRows = [
  { member_id: "u-b", member_name: "Bea", member_role: "customer_service", total_added: 3, engaged: 2, scheduled: 2, completed: 1, cancelled: 1 },
  { member_id: "u-d", member_name: "Dee", member_role: "cs_admin", total_added: "10", engaged: "9", scheduled: "4", completed: "2", cancelled: "3" },
  { member_id: "u-x", member_name: null, member_role: "customer_service", total_added: 0, engaged: 0, scheduled: 0, completed: 0, cancelled: 0 },
];
function mount() {
  return render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><TooltipProvider><Analytics /></TooltipProvider></QueryClientProvider>);
}
const rows = () => within(screen.getByRole("table")).getAllByRole("row").slice(1).map((row) => within(row).getAllByRole("cell").map((cell) => cell.textContent));
beforeEach(() => {
  state.role = "customer_service"; state.grants = []; state.leads = [];
  state.rpc.mockReset().mockResolvedValue({ data: teamRows, error: null });
  state.from.mockReset().mockImplementation(() => {
    const query = { select: () => query, eq: () => query, then: (resolve: (value: unknown) => unknown) => Promise.resolve({ data: [], error: null }).then(resolve) };
    return query;
  });
});
afterEach(cleanup);

describe("CS Team Performance access in Analytics", () => {
  it("shows only the CS Team Performance section, with team-wide counts, when Analytics is off", async () => {
    state.grants = ["cs_team_performance"];
    mount();
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("CS Team Performance");
    expect(screen.getAllByRole("tab").map((tab) => tab.textContent)).toEqual(["CS Team Performance", "Performance Graph"]);
    expect(screen.getByRole("tab", { name: "CS Team Performance" })).toHaveAttribute("aria-selected", "true");
    expect(screen.queryByText("Overview")).not.toBeInTheDocument();
    await screen.findByText("Dee");
    expect(rows()).toEqual([
      ["Dee", "CS Admin", "10", "9", "4", "2", "3", "20.0% (Not Yet Evaluated)"],
      ["Bea", "CS", "3", "2", "2", "1", "1", "33.3% (Not Yet Evaluated)"],
      ["Unknown CS Agent", "CS", "0", "0", "0", "0", "0", "0.0% (Not Yet Evaluated)"],
    ]);
    // One aggregate call; no lead rows, roles or profiles are read in the browser.
    expect(state.rpc).toHaveBeenCalledTimes(1);
    expect(state.rpc.mock.calls[0][0]).toBe("cs_team_performance");
    expect(state.rpc.mock.calls[0][1]).toEqual({ p_start: expect.any(String), p_end: expect.any(String) });
    expect(state.from).not.toHaveBeenCalled();
  });

  it("shows the Cancelled column as unavailable, not 0, until the database update is applied", async () => {
    state.grants = ["cs_team_performance"];
    state.rpc.mockResolvedValue({ data: teamRows.map(({ cancelled: _omit, ...row }) => row), error: null });
    mount();
    await screen.findByText("Dee");
    expect(within(screen.getByRole("table")).getByRole("columnheader", { name: "Cancelled" })).toBeInTheDocument();
    expect(rows().map((row) => row[6])).toEqual(["—", "—", "—"]);
    expect(rows()[0]).toEqual(["Dee", "CS Admin", "10", "9", "4", "2", "—", "20.0% (Not Yet Evaluated)"]);
  });

  it("rejects a malformed cancelled count instead of showing it", async () => {
    state.grants = ["cs_team_performance"];
    state.rpc.mockResolvedValue({ data: [{ ...teamRows[0], cancelled: -1 }], error: null });
    mount();
    expect(await screen.findByRole("alert")).toHaveTextContent("unexpected data");
  });

  it("colours conversion by target, keeps zeros neutral and explains cancelled share", async () => {
    state.grants = ["cs_team_performance"];
    const member = (id: string, total: number, completed: number, cancelled: number) =>
      ({ member_id: id, member_name: id, member_role: "customer_service", total_added: total, engaged: total, scheduled: completed, completed, cancelled });
    state.rpc.mockResolvedValue({
      data: [member("Good", 250, 30, 5), member("Fair", 300, 20, 9), member("Low", 400, 20, 0), member("Small", 249, 249, 0)],
      error: null,
    });
    mount();
    await screen.findByText("Good");
    const row = (name: string) => screen.getByText(name).closest("tr") as HTMLElement;
    const band = (name: string) => row(name).querySelector("[data-band]") as HTMLElement;

    expect(band("Good")).toHaveAttribute("data-band", "good");
    expect(band("Good")).toHaveClass("text-emerald-600");
    expect(band("Good")).toHaveTextContent("12.0% (Good)");
    expect(band("Fair")).toHaveAttribute("data-band", "fair");
    expect(band("Fair")).toHaveClass("text-amber-600");
    expect(band("Low")).toHaveAttribute("data-band", "low");
    expect(band("Low")).toHaveClass("text-red-600");
    // 100% from 249 leads is still not evaluated.
    expect(band("Small")).toHaveAttribute("data-band", "insufficient");
    expect(band("Small")).toHaveClass("text-muted-foreground");
    expect(band("Small")).toHaveTextContent("100.0% (Not Yet Evaluated)");

    // A zero is neutral, never green or red.
    const cells = (name: string) => within(row(name)).getAllByRole("cell");
    expect(cells("Low")[6]).toHaveTextContent("0");
    expect(cells("Low")[6]).not.toHaveClass("text-red-600");
    expect(cells("Good")[6]).toHaveClass("text-red-600");
    expect(within(cells("Fair")[6]).getByText("9")).toHaveAttribute("title", "9 of 300 leads cancelled (3.0%)");
    expect(within(cells("Good")[6]).getByText("5")).toHaveAttribute("title", "5 of 250 leads cancelled (2.0%)");

    expect(screen.getByText(/Good ≥12%/)).toBeInTheDocument();
    expect(screen.getByText(/Not Yet Evaluated \(fewer than 250 leads\)/)).toBeInTheDocument();
  });

  it("reloads the team counts for a new date range", async () => {
    state.grants = ["cs_team_performance"];
    mount();
    await screen.findByText("Dee");
    fireEvent.click(screen.getByRole("button", { name: "7d" }));
    await vi.waitFor(() => expect(state.rpc).toHaveBeenCalledTimes(2));
    const [first, second] = state.rpc.mock.calls.map((call) => Date.parse(call[1].p_start));
    expect(second).toBeGreaterThan(first);
  });

  it("keeps the full page and the scoped report for Analytics without the CS grant", async () => {
    state.grants = ["analytics"];
    const lead = (id: string, status: string) => ({ id, created_at: new Date().toISOString(), status, service_type: "x", number_name: null, assigned_cs: null, created_by: "cs-user" });
    state.leads = [lead("l1", "paid"), lead("l2", "cancelled"), lead("l3", "cancellation_requested")];
    state.from.mockImplementation((table: string) => {
      const data = table === "user_roles" ? [{ user_id: "cs-user", role: "customer_service" }] : table === "profiles_public" ? [{ id: "cs-user", full_name: "Me" }] : [];
      const query = { select: () => query, eq: () => query, then: (resolve: (value: unknown) => unknown) => Promise.resolve({ data, error: null }).then(resolve) };
      return query;
    });
    mount();
    expect(screen.getByRole("tablist", { name: "Analytics views" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("tab", { name: "CS Team Performance" }));
    expect(await screen.findByText("Me")).toBeInTheDocument();
    // Only status cancelled counts; a pending cancellation request does not.
    expect(rows()).toEqual([["Me", "CS", "3", "3", "1", "1", "1", "33.3% (Not Yet Evaluated)"]]);
    expect(state.rpc).not.toHaveBeenCalled();
  });

  it.each([
    [{ code: "42501", message: "denied" }, "not enabled for your account"],
    [{ code: "500", message: "boom" }, "could not be loaded"],
  ])("reports a failed or denied load without claiming there were no leads", async (error, text) => {
    state.grants = ["cs_team_performance"];
    state.rpc.mockResolvedValue({ data: null, error });
    mount();
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(text);
    expect(screen.queryByText("No leads added by CS/Admin in this date range.")).not.toBeInTheDocument();
    state.rpc.mockResolvedValue({ data: teamRows, error: null });
    fireEvent.click(within(alert).getByRole("button", { name: "Retry" }));
    expect(await screen.findByText("Dee")).toBeInTheDocument();
  });
});

describe("Column formulas", () => {
  beforeEach(() => { vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} }); state.grants = ["cs_team_performance"]; });
  const heading = (name: string) => screen.findByRole("button", { name });

  it.each([
    ["Total Added", /Leads this person created/],
    ["Engaged", /Total Added − leads still in "Needs Quote" or "Waiting Complete Details"/],
    ["Scheduled", /Scheduled, Tech Conversate Cx, Job in Progress/],
    ["Jobs Completed", /Job Done, Partial Paid or Paid/],
    ["Cancelled", /Pending cancellations are not counted/],
    ["Conversion Rate", /Jobs Completed ÷ Total Added × 100/],
  ])("%s shows its formula on keyboard focus and hides it on blur", async (name, formula) => {
    mount();
    const button = await heading(name);
    expect(screen.queryByRole("tooltip")).toBeNull();
    fireEvent.focus(button);
    expect(await screen.findByRole("tooltip")).toHaveTextContent(formula);
    expect(screen.getByRole("tooltip")).toHaveTextContent(`${name} Formula`);
    fireEvent.blur(button);
    expect(screen.queryByRole("tooltip")).toBeNull();
  });

  it("opens on a tap, and Team Member and Role have no formula", async () => {
    mount();
    fireEvent.click(await heading("Engaged"));
    expect(await screen.findByRole("tooltip")).toHaveTextContent("Engaged Formula");
    expect(within(screen.getByRole("table")).getAllByRole("button")).toHaveLength(6);
  });
});

describe("Performance Graph tab", () => {
  const month = new Date().toISOString().slice(0, 7);
  const trend = [{ month: `${month}-01`, member_id: "u-b", member_name: "Bea", member_role: "customer_service", total_added: 40, engaged: 30, scheduled: 10, completed: 8, cancelled: 2 }];
  const open = () => fireEvent.click(screen.getByRole("tab", { name: "Performance Graph" }));

  it("loads the team's months only when opened, for a user with the CS grant alone", async () => {
    state.grants = ["cs_team_performance"];
    state.rpc.mockImplementation(async (name: string) => ({ data: name === "cs_team_performance_trend" ? trend : teamRows, error: null }));
    mount();
    await screen.findByText("Dee");
    expect(state.rpc.mock.calls.map((call) => call[0])).toEqual(["cs_team_performance"]);
    open();
    expect(await screen.findByRole("heading", { name: /^Bea/ })).toBeInTheDocument();
    expect(state.rpc.mock.calls.map((call) => call[0])).toEqual(["cs_team_performance", "cs_team_performance_trend"]);
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("Performance Graph");
    // The report's day filter does not apply here.
    expect(screen.queryByRole("button", { name: "30d" })).not.toBeInTheDocument();
    // Changing the period reuses the loaded months.
    fireEvent.click(screen.getByRole("radio", { name: "12 months" }));
    expect(screen.getByRole("heading", { name: "Ranking, last 12 months" })).toBeInTheDocument();
    expect(state.rpc).toHaveBeenCalledTimes(2);
    expect(state.from).not.toHaveBeenCalled();
  });

  it("uses only readable leads for Analytics users without the CS grant", async () => {
    state.grants = ["analytics"];
    state.leads = ["paid", "cancelled"].map((status, i) => ({ id: `l${i}`, created_at: new Date().toISOString(), status, service_type: "x", number_name: null, assigned_cs: null, created_by: "cs-user" }));
    state.from.mockImplementation((table: string) => {
      const data = table === "user_roles" ? [{ user_id: "cs-user", role: "customer_service" }] : table === "profiles_public" ? [{ id: "cs-user", full_name: "Me" }] : [];
      const query = { select: () => query, eq: () => query, then: (resolve: (value: unknown) => unknown) => Promise.resolve({ data, error: null }).then(resolve) };
      return query;
    });
    mount(); open();
    expect(await screen.findByRole("heading", { name: /^Me/ })).toBeInTheDocument();
    expect(screen.getByText(/only on the leads you can access/)).toBeInTheDocument();
    expect(state.rpc).not.toHaveBeenCalled();
  });

  it.each([
    [{ code: "42501", message: "denied" }, "not enabled for your account"],
    [{ code: "500", message: "boom" }, "could not be loaded"],
  ])("reports a denied or failed load, then recovers on Retry", async (error, text) => {
    state.grants = ["cs_team_performance"];
    state.rpc.mockResolvedValue({ data: null, error });
    mount(); open();
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(text);
    state.rpc.mockResolvedValue({ data: trend, error: null });
    fireEvent.click(within(alert).getByRole("button", { name: "Retry" }));
    expect(await screen.findByRole("heading", { name: /^Bea/ })).toBeInTheDocument();
  });
});

describe("Leads by Department tab", () => {
  it("is offered to Admin and opens the department report for the selected range", () => {
    state.role = "admin";
    mount();
    fireEvent.click(screen.getByRole("button", { name: "All Time" }));
    fireEvent.click(screen.getByRole("tab", { name: "Leads by Department" }));
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("Leads by Department");
    expect(screen.getByTestId("department-report")).toHaveAttribute("data-start", "0");
  });

  it.each([["cs_admin", ["analytics"]], ["customer_service", ["analytics"]], ["processor", ["analytics"]]])(
    "is hidden from %s even with the Analytics grant", (role, grants) => {
      state.role = role; state.grants = grants;
      mount();
      expect(screen.getByRole("tablist", { name: "Analytics views" })).toBeInTheDocument();
      expect(screen.queryByRole("tab", { name: "Leads by Department" })).not.toBeInTheDocument();
      expect(screen.queryByTestId("department-report")).not.toBeInTheDocument();
    });
});

describe("Lead Coverage & Sources in Analytics", () => {
  it.each(["admin", "cs_admin"])("opens for %s with Analytics", (role) => {
    state.role = role; state.grants = ["analytics"];
    mount();
    fireEvent.click(screen.getByRole("tab", { name: "Lead Coverage & Sources" }));
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("Lead Coverage & Sources");
    expect(screen.getByTestId("coverage-report")).toBeInTheDocument();
  });

  it.each([["cs_admin", ["cs_team_performance"]], ["customer_service", ["analytics"]], ["processor", ["analytics"]]])(
    "is hidden from %s with only %j", (role, grants) => {
      state.role = role; state.grants = grants;
      mount();
      expect(screen.queryByRole("tab", { name: "Lead Coverage & Sources" })).not.toBeInTheDocument();
      expect(screen.queryByTestId("coverage-report")).not.toBeInTheDocument();
    });
});
