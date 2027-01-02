import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { CoverageAnalyticsLead } from "@/lib/lead-coverage-analytics";
import { LeadCoverageSources } from "./LeadCoverageSources";

const mocks = vi.hoisted(() => ({ role: "admin", grants: [] as string[], rpc: vi.fn(), from: vi.fn() }));
vi.mock("@/contexts/AuthContext", () => ({ useAuth: () => ({
  role: mocks.role, user: { id: "user-1" }, canAccess: (item: string) => mocks.role === "admin" || mocks.grants.includes(item),
}) }));
vi.mock("@/integrations/supabase/client", () => ({ supabase: { rpc: mocks.rpc, from: mocks.from } }));
vi.mock("recharts", () => ({
  Bar: () => null, BarChart: () => null, CartesianGrid: () => null, Legend: () => null,
  ResponsiveContainer: () => null, Tooltip: () => null, XAxis: () => null, YAxis: () => null,
}));

const respond = (data: unknown, error: { message: string } | null = null) =>
  mocks.rpc.mockImplementation(() => ({ abortSignal: () => Promise.resolve({ data, error }) }));
const row = (overrides: Partial<CoverageAnalyticsLead> = {}): CoverageAnalyticsLead => ({
  created_at: "2026-10-09T12:00:00Z", coverage_level: "good", coverage_area_label: "Dallas, TX", city: "Dallas", state: "TX", number_name: "Line A", ...overrides,
});
function renderReport(rangeError?: string) {
  return render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><LeadCoverageSources startMs={Date.parse("2026-10-01")} endMs={Date.parse("2026-10-10")} rangeError={rangeError} /></QueryClientProvider>);
}
const findReport = () => screen.findByRole("region", { name: "Lead Coverage & Sources report" });
const total = (region: HTMLElement) => within(region).getByText("Total incoming jobs").parentElement;

describe("Lead coverage report", () => {
  beforeEach(() => { mocks.role = "admin"; mocks.grants = []; mocks.rpc.mockReset(); mocks.from.mockReset(); });

  it.each([["processor", ["analytics"]], ["customer_service", ["analytics"]], ["cs_admin", ["cs_team_performance"]]])(
    "does not query or render the report for %s with %j", (role, grants) => {
      mocks.role = role; mocks.grants = grants;
      renderReport();
      expect(screen.queryByRole("region", { name: "Lead Coverage & Sources report" })).not.toBeInTheDocument();
      expect(mocks.rpc).not.toHaveBeenCalled();
    });

  it("gives CS Admin with Analytics the server's full totals, not their own lead scope", async () => {
    mocks.role = "cs_admin"; mocks.grants = ["analytics"];
    respond([row(), row({ coverage_level: "bad" })]);
    renderReport();
    const region = await findReport();
    expect(total(region)).toHaveTextContent("2");
    expect(within(region).getByText("Admin and CS Admin report")).toBeInTheDocument();
    // Reading leads directly would leave out statuses hidden from CS Admin.
    expect(mocks.from).not.toHaveBeenCalled();
  });

  it("rejects invalid custom ranges before making a request", () => {
    renderReport("Start date must be on or before the end date.");
    expect(screen.getByRole("alert")).toHaveTextContent("Start date must be on or before the end date.");
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it("counts more than 1,000 leads in one request and keeps unknown coverage out of bad coverage", async () => {
    respond([...Array.from({ length: 1000 }, () => row()), row({ coverage_level: null, number_name: "Line B" })]);
    renderReport();
    const region = await findReport();
    await waitFor(() => expect(total(region)).toHaveTextContent((1001).toLocaleString()));
    expect(within(region).getByText("Unknown Coverage").parentElement).toHaveTextContent("1");
    expect(within(region).getByText("Bad Coverage").parentElement).toHaveTextContent("0");
    expect(mocks.rpc).toHaveBeenCalledTimes(1);
    expect(mocks.rpc).toHaveBeenCalledWith("get_lead_coverage_report", { p_start: "2026-10-01T00:00:00.000Z", p_end: "2026-10-10T00:00:00.000Z" });
  });

  it("filters all report totals when a source row is selected and resets on demand", async () => {
    respond([row(), row({ coverage_level: "bad", number_name: "Line B" })]);
    renderReport();
    const region = await findReport();
    fireEvent.click(within(region).getByRole("button", { name: "Line B" }));
    expect(total(region)).toHaveTextContent("1");
    expect(within(region).getByText("Good Coverage").parentElement).toHaveTextContent("0");
    fireEvent.click(within(region).getByRole("button", { name: "Reset filters" }));
    expect(total(region)).toHaveTextContent("2");
  });

  it("shows a refusal and recovers on Try again", async () => {
    respond(null, { message: "You do not have access to the Lead Coverage report" });
    renderReport();
    expect(await screen.findByRole("alert")).toHaveTextContent("You do not have access to the Lead Coverage report");
    respond([row()]);
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(total(await findReport())).toHaveTextContent("1");
  });

  it("rejects malformed data instead of showing zero totals", async () => {
    respond({ unexpected: true });
    renderReport();
    expect(await screen.findByRole("alert")).toHaveTextContent("unexpected data");
  });
});
