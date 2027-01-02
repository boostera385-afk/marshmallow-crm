import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import TechnicianDelayPopup from "./TechnicianDelayPopup";

const state = vi.hoisted(() => ({ role: "processor", rows: [] as unknown[], read: vi.fn(), marked: vi.fn() }));
vi.mock("@/contexts/AuthContext", () => { const user = { id: "u1", created_at: "2026-01-01" }; return { useAuth: () => ({ user, role: state.role, fullyAuthenticated: true }) }; });
vi.mock("@/lib/active-alerts", async (original) => ({ ...(await original<object>()), readActiveAlerts: state.read }));
vi.mock("@/lib/realtime", () => ({ subscribeToNotifications: () => () => undefined }));
vi.mock("@/lib/realtime-health", () => ({ useRealtimeAwareInterval: () => 60_000, useRealtimeReconnect: () => undefined }));
vi.mock("@/integrations/supabase/client", () => ({ supabase: { from: () => ({ update: (value: unknown) => ({ in: async (_: string, ids: string[]) => { state.marked(value, ids); return { error: null }; } }) }) } }));

const row = (id: string, message: string) => ({ id, title: "Technician Delay Alert", message, lead_id: `lead-${id}`, kind: "technician_delay_alert", created_at: "2027-01-02T15:00:00Z", read: false });
const view = () => render(<MemoryRouter><Routes><Route path="/" element={<TechnicianDelayPopup />} /><Route path="/leads/:id" element={<p>Job page</p>} /></Routes></MemoryRouter>);
beforeEach(() => { state.role = "processor"; state.marked.mockReset(); state.read.mockReset().mockImplementation(async () => state.rows); state.rows = [row("1", "Not delivered. Please call."), row("2", "Two jobs today.")]; });
afterEach(cleanup);

it("shows one problem at a time and marks it read when dismissed", async () => {
  view();
  expect(await screen.findByRole("alertdialog")).toHaveTextContent("Not delivered. Please call.");
  fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
  expect(screen.getByRole("alertdialog")).toHaveTextContent("Two jobs today.");
  expect(state.marked).toHaveBeenCalledWith({ read: true }, ["1"]);
});
it("opens the job", async () => {
  view();
  fireEvent.click(await screen.findByRole("button", { name: /Open job/ }));
  expect(await screen.findByText("Job page")).toBeInTheDocument();
});
it("reads nothing for CS Admin, whose view hides technicians", async () => {
  state.role = "cs_admin";
  view();
  await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
  expect(state.read).not.toHaveBeenCalled();
});
