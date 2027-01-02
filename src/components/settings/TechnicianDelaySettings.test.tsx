import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { TechnicianDelaySettings } from "./TechnicianDelaySettings";

const rpc = vi.hoisted(() => vi.fn());
vi.mock("@/contexts/AuthContext", () => ({ useAuth: () => ({ role: "admin" }) }));
vi.mock("@/integrations/supabase/client", () => ({ supabase: { rpc } }));
vi.mock("@/lib/realtime", () => ({ subscribeToTableChanges: () => () => undefined }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
const view = () => render(<QueryClientProvider client={new QueryClient()}><TechnicianDelaySettings /></QueryClientProvider>);

beforeEach(() => { rpc.mockReset().mockImplementation(async (_: string, { p_mode }: { p_mode: string | null }) => ({
  data: { mode: p_mode ?? "trial", texts_24h: 2, daily_limit: 50, checks: [{ id: "c", job_id: "J-1", decision: "late", action: "trial_send", quote: "Where is he", created_at: "2027-01-02T15:00:00Z" }] }, error: null })); });
afterEach(cleanup);

it("asks before real texts start, then switches On", async () => {
  view();
  await waitFor(() => expect(screen.getByRole("button", { name: "Trial" })).toHaveAttribute("aria-pressed", "true"));
  fireEvent.click(screen.getByRole("button", { name: "On" }));
  expect(rpc).toHaveBeenCalledTimes(1);
  fireEvent.click(await screen.findByRole("button", { name: "Turn on" }));
  await waitFor(() => expect(rpc).toHaveBeenLastCalledWith("technician_delay_alert_settings", { p_mode: "on" }));
});
it("shows what AI would have done in Trial", async () => {
  view();
  fireEvent.click(await screen.findByRole("button", { name: /Show the last 1/ }));
  expect(screen.getByText(/Would text the technician/)).toBeInTheDocument();
  expect(screen.getByText("“Where is he”")).toBeInTheDocument();
});
it("says so and offers no switch when the database update is missing", async () => {
  rpc.mockResolvedValue({ data: null, error: { code: "PGRST202" } });
  view();
  expect(await screen.findByText(/Unavailable until/)).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "On" })).toBeDisabled();
});
