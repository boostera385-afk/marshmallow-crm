import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import Settings from "./Settings";

const state = vi.hoisted(() => ({
  columnExists: true,
  updateRows: 1,
  updates: [] as { values: Record<string, unknown>; id: string }[],
}));
const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn(), loading: vi.fn() }));

vi.mock("@/contexts/AuthContext", () => ({
  useAuth: () => ({ user: { id: "admin-1" }, role: "admin", profileLoaded: true }),
}));
vi.mock("sonner", () => ({ toast }));
vi.mock("@/integrations/supabase/client", () => {
  const profiles = [
    { id: "opr-1", full_name: "Olive Operator" },
    { id: "opr-2", full_name: "Oscar Operator" },
    { id: "proc-1", full_name: "Paula Processor" },
  ];
  const result = (table: string, columns: string) => {
    if (table === "user_roles") {
      return { data: [{ user_id: "opr-1", role: "opr" }, { user_id: "opr-2", role: "opr_admin" }, { user_id: "proc-1", role: "processor" }], error: null };
    }
    if (table !== "profiles") return { data: [], error: null, count: 0 };
    if (columns.includes("can_write_opr_notes")) {
      return state.columnExists
        ? { data: profiles.map((p) => ({ id: p.id, can_write_opr_notes: p.id !== "opr-2" })), error: null }
        : { data: null, error: { message: "column does not exist" } };
    }
    return { data: profiles, error: null };
  };
  const from = (table: string) => {
    let columns = "";
    let values: Record<string, unknown> | null = null;
    const query: unknown = new Proxy({}, {
      get: (_target, prop) => {
        if (prop === "then") {
          const value = values
            ? { data: Array.from({ length: state.updateRows }, () => ({ id: "x" })), error: null }
            : result(table, columns);
          return (resolve: (v: unknown) => void) => resolve(value);
        }
        return (...args: unknown[]) => {
          if (prop === "select" && !values) columns = String(args[0] ?? "");
          if (prop === "update") values = args[0] as Record<string, unknown>;
          if (prop === "eq" && values) state.updates.push({ values, id: String(args[1]) });
          return query;
        };
      },
    });
    return query;
  };
  return { supabase: { from, rpc: () => from("rpc"), functions: { invoke: async () => ({ data: null, error: null }) } } };
});

beforeEach(() => {
  state.columnExists = true;
  state.updateRows = 1;
  state.updates = [];
  toast.success.mockClear();
  toast.error.mockClear();
});
afterEach(cleanup);

// The matrix also renders phone cards; read the desktop table only.
const oprSwitch = (name: string) =>
  within(screen.getByRole("region", { name: "Feature permissions table" })).queryByRole("switch", { name: `OPR Notes for ${name}` });

async function openFeatureAccess() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={client}><Settings /></QueryClientProvider>);
  fireEvent.click(await screen.findByRole("tab", { name: "Feature Access" }));
  await screen.findByRole("region", { name: "Feature permissions table" });
  await waitFor(() => expect(oprSwitch("Olive Operator")).toBeInTheDocument());
  return oprSwitch("Olive Operator")!;
}

describe("Feature Access > OPR Notes", () => {
  it("shows the saved value for both operator roles and no switch for other roles", async () => {
    expect(await openFeatureAccess()).toBeChecked();
    expect(oprSwitch("Oscar Operator")).not.toBeChecked();
    expect(oprSwitch("Paula Processor")).toBeNull();
  });

  it("switches one operator off", async () => {
    fireEvent.click(await openFeatureAccess());
    await waitFor(() => expect(oprSwitch("Olive Operator")).not.toBeChecked());
    expect(state.updates).toEqual([{ values: { can_write_opr_notes: false }, id: "opr-1" }]);
    expect(toast.success).toHaveBeenCalledWith("OPR Notes revoked");
  });

  it("stays on and reports it when the database refuses the change", async () => {
    state.updateRows = 0;
    fireEvent.click(await openFeatureAccess());
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith("Failed to update OPR Notes: Not permitted"));
    expect(oprSwitch("Olive Operator")).toBeChecked();
  });

  it("still lists users, with access on, before the migration is applied", async () => {
    state.columnExists = false;
    expect(await openFeatureAccess()).toBeChecked();
    expect(oprSwitch("Oscar Operator")).toBeChecked();
  });
});
