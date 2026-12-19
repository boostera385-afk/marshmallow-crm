import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AppRole } from "@/types";
import type { NotificationChange } from "@/lib/realtime";
import { useAiJobAlerts } from "./useAiJobAlerts";

type Read = { table: string; columns: string; filters: Record<string, unknown> };
const state = vi.hoisted(() => ({
  role: "processor" as AppRole,
  // Stable, like the real AuthContext: a new object each render would re-run every effect.
  user: { id: "synthetic-user" },
  reads: [] as Read[],
  updates: [] as Read[],
  alerts: [] as Record<string, unknown>[],
  leads: [] as Record<string, unknown>[],
  leadError: null as { message: string } | null,
  listeners: [] as ((payload: NotificationChange) => void)[],
}));
vi.mock("@/contexts/AuthContext", () => ({ useAuth: () => ({ user: state.user, role: state.role, fullyAuthenticated: true }) }));
vi.mock("@/lib/realtime", () => ({ subscribeToNotifications: (_user: string, listener: (payload: NotificationChange) => void) => {
  state.listeners.push(listener);
  return () => { state.listeners = state.listeners.filter((each) => each !== listener); };
} }));
vi.mock("@/integrations/supabase/client", () => ({ supabase: {
  from: (table: string) => {
    const read: Read = { table, columns: "", filters: {} };
    let update = false;
    const finish = () => {
      if (update) { state.updates.push(read); return Promise.resolve({ data: null, error: null }); }
      state.reads.push(read);
      if (table === "leads") return Promise.resolve({ data: state.leadError ? null : state.leads, error: state.leadError });
      const kinds = read.filters.kind as string[];
      return Promise.resolve({ data: state.alerts.filter((row) => kinds.includes(row.kind as string)), error: null });
    };
    const query = {
      select: (columns: string) => { read.columns = columns; return query; },
      eq: (key: string, value: unknown) => { read.filters[key] = value; return query; },
      in: (key: string, value: unknown) => { read.filters[key] = value; return query; },
      gte: () => query, order: () => query, limit: () => query,
      update: (value: unknown) => { update = true; read.filters.update = value; return query; },
      then: (resolve: (value: unknown) => unknown, reject?: (reason: unknown) => unknown) => finish().then(resolve, reject),
    };
    return query;
  },
} }));

const row = (id: string, kind: string, lead: string) => ({ id, kind, lead_id: lead, title: "t", message: `m ${id}`, created_at: `2026-12-09T10:00:0${id.length}Z`, read: false });
async function flush() { await act(async () => { await vi.advanceTimersByTimeAsync(50); }); }

beforeEach(() => {
  vi.useFakeTimers();
  state.role = "processor"; state.reads = []; state.updates = []; state.listeners = []; state.leadError = null;
  state.alerts = [row("s1", "ai_job_suggestion", "lead-1"), row("p1", "ai_payment_pending", "lead-2")];
  state.leads = [{ id: "lead-1", job_id: "MM-1", customer_name: "Jane", status: "scheduled", tech_name: null, service_type: null }];
});
afterEach(() => { cleanup(); vi.useRealTimers(); });

describe("useAiJobAlerts", () => {
  it("reads every AI alert kind in one batched query, then only the leads they name", async () => {
    const { result } = renderHook(() => useAiJobAlerts());
    await flush();
    const notificationReads = state.reads.filter((read) => read.table === "notifications");
    expect(notificationReads).toHaveLength(1);
    expect([...(notificationReads[0].filters.kind as string[])].sort()).toEqual([
      "ai_conversate_suggestion", "ai_job_delayed", "ai_job_suggestion", "ai_payment_pending", "ai_payment_suggestion", "ai_tech_conversate"]);
    expect(notificationReads[0].filters).toMatchObject({ user_id: "synthetic-user", read: false });
    expect(state.reads.find((read) => read.table === "leads")).toMatchObject({ columns: "id, job_id, customer_name, status, tech_name, service_type", filters: { id: ["lead-1", "lead-2"] } });
    expect(result.current.items.map((item) => item.kind).sort()).toEqual(["ai_job_suggestion", "ai_payment_pending"]);
  });
  it.each(["customer_service", "cs_admin", "opr", "opr_admin"] as AppRole[])("reads nothing for %s (technician chats are Admin/Processor only)", async (role) => {
    state.role = role;
    const { result } = renderHook(() => useAiJobAlerts());
    await flush();
    expect(state.reads).toEqual([]);
    expect(result.current.items).toEqual([]);
    expect(state.listeners).toHaveLength(0);
  });
  it("still shows alerts when lead details cannot be read (no move offered)", async () => {
    state.leadError = { message: "offline" };
    const { result } = renderHook(() => useAiJobAlerts());
    await flush();
    expect(result.current.items.find((item) => item.kind === "ai_job_suggestion")).toMatchObject({ leadStatus: null, customerName: "Lead" });
  });
  it("re-reads when an AI alert arrives or is closed by the server, but not for other alerts", async () => {
    renderHook(() => useAiJobAlerts());
    await flush();
    const before = state.reads.length;
    act(() => state.listeners.forEach((listener) => listener({ eventType: "INSERT", new: { kind: "urgent_job" } } as NotificationChange)));
    await flush();
    expect(state.reads.length).toBe(before);
    act(() => state.listeners.forEach((listener) => listener({ eventType: "UPDATE", new: { kind: "ai_job_suggestion", read: true } } as NotificationChange)));
    await flush();
    expect(state.reads.length).toBeGreaterThan(before);
  });
  it("hides a dismissed card at once, marks it read, and does not bring it back on the next poll", async () => {
    const { result } = renderHook(() => useAiJobAlerts());
    await flush();
    await act(async () => { await result.current.markRead(["s1"]); });
    expect(result.current.items.map((item) => item.kind)).toEqual(["ai_payment_pending"]);
    expect(state.updates[0]).toMatchObject({ table: "notifications", filters: { update: { read: true }, id: ["s1"] } });
    // The write has not landed for the next read: the row is still unread there.
    const reads = state.reads.length;
    act(() => { void result.current.refresh(); });
    await flush();
    expect(state.reads.length).toBeGreaterThan(reads);
    expect(result.current.items.map((item) => item.kind)).toEqual(["ai_payment_pending"]);
  });
});
