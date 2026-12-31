import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createUrgentStatusHandler } from "../../supabase/functions/_shared/urgent-status-handler";

/** Runs the real Edge Function handler against an in-memory API; nothing leaves the process. */
type Row = Record<string, unknown>;
const state = {
  tables: {} as Record<string, Record<string, unknown>[]>,
  fail: null as null | ((table: string, filters: string[]) => boolean),
  requests: [] as { table: string; filters: string[]; url: number }[],
  upserts: [] as Record<string, unknown>[],
  stamped: [] as string[],
  summary: null as null | Record<string, unknown>,
};

const fakeClient = () => ({
    auth: { getUser: async () => ({ data: { user: { id: "u1" } }, error: null }) },
    rpc: async (name: string, args: { p_summary?: Row }) => {
      if (name === "finish_ai_status_refresh") state.summary = args.p_summary ?? null;
      return { data: true, error: null };
    },
    from: (table: string) => {
      const filters: string[] = [];
      const tests: ((row: Row) => boolean)[] = [];
      let update = false;
      let ids: string[] = [];
      const get = (row: Row, column: string) => column.split(".").reduce<unknown>((value, key) => (value as Row)?.[key], row);
      const query = {
        select: () => query, order: () => query, limit: () => query,
        update: () => { update = true; return query; },
        upsert: async (row: Row) => { state.upserts.push(row); return { error: null }; },
        eq: (column: string, value: unknown) => { filters.push(`${column}=${value}`); tests.push((row) => get(row, column) === value); return query; },
        neq: (column: string, value: unknown) => { filters.push(`${column}!=${value}`); tests.push((row) => get(row, column) !== value); return query; },
        in: (column: string, values: string[]) => { filters.push(`${column}~${values.join(",")}`); ids = values; tests.push((row) => values.includes(get(row, column) as string)); return query; },
        maybeSingle: async () => ({ data: null, error: null }),
        then: (resolve: (value: unknown) => unknown) => {
          const url = filters.join("&").length;
          state.requests.push({ table, filters, url });
          // The live API refuses very long URLs and returns at most 1,000 rows.
          if (url > 16_000 || state.fail?.(table, filters)) return Promise.resolve({ data: null, error: { message: "synthetic failure" } }).then(resolve);
          if (update) { state.stamped.push(...ids); return Promise.resolve({ error: null }).then(resolve); }
          return Promise.resolve({ data: (state.tables[table] ?? []).filter((row) => tests.every((test) => test(row))).slice(0, 1000), error: null }).then(resolve);
        },
      };
      return query;
    },
});

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const phone = (n: number) => `+1555${String(n).padStart(7, "0")}`;
const AT = "2026-12-26T08:00:00Z";
const ai = vi.fn();
const handler = createUrgentStatusHandler({ createClient: fakeClient as never, env: () => "synthetic" });

function seed(leads: { n: number; status: string; label?: string }[]) {
  const rows = leads.map(({ n, status }) => ({ id: id(n), status, customer_phone: phone(n) }));
  state.tables = {
    leads: rows,
    lead_ai_statuses: leads.flatMap(({ n, label }, i) => label
      ? [{ lead_id: id(n), status: label, checked_at: AT, last_message_at: AT, leads: rows[i] }] : []),
    quo_conversations: leads.map(({ n }) => ({ id: `c${n}`, customer_number: phone(n), last_message_at: AT, last_message_time: AT })),
    quo_messages: leads.map(({ n }) => ({ conversation_id: `c${n}`, sender: "customer", text: "Hello", message_time: AT })),
  };
}
const run = async () => {
  const response = await handler(new Request("https://synthetic.invalid", { method: "POST", headers: { "x-cron-secret": "synthetic" } }));
  return { status: response.status, body: await response.json() };
};

beforeEach(() => {
  Object.assign(state, { fail: null, requests: [], upserts: [], stamped: [], summary: null });
  ai.mockReset().mockImplementation(async () => new Response(JSON.stringify({ choices: [{ message: { content: '{"status":"Awaiting Response"}' } }] })));
  vi.stubGlobal("fetch", ai);
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe("refresh-urgent-statuses", () => {
  it("corrects cancelled leads with more than 1,000 saved statuses, using short requests", async () => {
    seed([
      ...Array.from({ length: 1100 }, (_, n) => ({ n, status: "job_done", label: "Schedule Confirmed" })),
      { n: 2000, status: "cancelled", label: "Schedule Confirmed" },
      { n: 2001, status: "cancellation_requested", label: "Awaiting Schedule" },
    ]);
    const { body } = await run();
    expect(state.upserts.map((row) => [row.lead_id, row.status])).toEqual([[id(2000), "Need to Cancel"], [id(2001), "Need to Cancel"]]);
    expect(body).toMatchObject({ ok: true, refreshed: 2, failed: 0, cancelled_read_failed: false });
    expect(Math.max(...state.requests.map((request) => request.url))).toBeLessThan(5000);
    expect(ai).not.toHaveBeenCalled();
  });

  it("does not rewrite cancelled leads that are already correct, or label other finished leads", async () => {
    seed([{ n: 1, status: "cancelled", label: "Need to Cancel" }, { n: 2, status: "paid", label: "Schedule Confirmed" }]);
    await run();
    expect(state.upserts).toEqual([]);
  });

  it("does not send an unchanged urgent chat to AI again when its status is past row 1,000", async () => {
    seed([...Array.from({ length: 1100 }, (_, n) => ({ n, status: "job_done", label: "Schedule Confirmed" })), { n: 3000, status: "urgent_job", label: "Awaiting Schedule" }]);
    const { body } = await run();
    expect(ai).not.toHaveBeenCalled();
    expect(state.stamped).toEqual([id(3000)]);
    expect(body).toMatchObject({ skipped: 1, refreshed: 0 });
  });

  it("skips unchanged chats on a manual refresh and still reads a chat with a new message", async () => {
    seed([{ n: 1, status: "urgent_job", label: "Awaiting Schedule" }, { n: 2, status: "urgent_job", label: "Awaiting Schedule" }]);
    state.tables.quo_conversations[1].last_message_at = "2026-12-26T09:00:00Z";
    state.tables.user_roles = [{ user_id: "u1", role: "admin" }];
    const response = await handler(new Request("https://synthetic.invalid", { method: "POST", headers: { Authorization: "Bearer synthetic" } }));
    expect(await response.json()).toMatchObject({ trigger: "manual", refreshed: 1, skipped: 1 });
    expect(ai).toHaveBeenCalledTimes(1);
    expect(state.stamped).toEqual([id(1)]);
  });

  it("reports a failed cancelled read and still refreshes urgent leads", async () => {
    seed([{ n: 1, status: "urgent_job" }, { n: 2, status: "cancelled", label: "Schedule Confirmed" }]);
    state.fail = (table, filters) => table === "lead_ai_statuses" && filters.some((filter) => filter.startsWith("leads.status"));
    const { body } = await run();
    expect(state.upserts).toMatchObject([{ lead_id: id(1), status: "Awaiting Response", source: "ai" }]);
    expect(body.cancelled_read_failed).toBe(true);
    expect(state.summary).toMatchObject({ cancelled_read_failed: true });
  });

  it.each(["quo_conversations", "lead_ai_statuses"])("stops without changing labels when %s cannot be read", async (table) => {
    seed([{ n: 1, status: "urgent_job", label: "Schedule Confirmed" }]);
    state.fail = (name, filters) => name === table && !filters.some((filter) => filter.startsWith("leads.status"));
    const { status } = await run();
    expect(status).toBe(500);
    expect(state.upserts).toEqual([]);
    expect(ai).not.toHaveBeenCalled();
    expect(state.summary).toMatchObject({ error: "synthetic failure" });
  });
});
