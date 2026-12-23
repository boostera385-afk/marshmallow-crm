import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AppRole } from "@/types";
import NoteThread from "./NoteThread";

const state = vi.hoisted(() => ({
  role: "opr" as AppRole,
  profile: { full_name: "Me" } as Record<string, unknown>,
  inserts: [] as Record<string, unknown>[],
  updates: [] as { id: string; content: string }[],
  insertError: null as { message: string } | null,
}));
const toastError = vi.hoisted(() => vi.fn());

vi.mock("./TechTracking", () => ({ TechTrackingPanel: () => null }));
vi.mock("sonner", () => ({ toast: { error: toastError, success: vi.fn() } }));
vi.mock("@/contexts/AuthContext", () => ({ useAuth: () => ({ user: { id: "me" }, role: state.role, profile: state.profile }) }));
vi.mock("@/integrations/supabase/client", () => ({ supabase: {
  from: () => {
    let pending: { content: string } | null = null;
    const query = {
      select: () => (pending ? Promise.resolve({ data: [{ id: "x" }], error: null }) : query),
      in: () => Promise.resolve({ data: [], error: null }),
      insert: (values: Record<string, unknown>) => {
        state.inserts.push(values);
        return Promise.resolve({ error: state.insertError });
      },
      update: (values: { content: string }) => { pending = values; return query; },
      eq: (key: string, value: string) => {
        if (pending && key === "id") state.updates.push({ id: value, content: pending.content });
        return query;
      },
      order: () => Promise.resolve({ data: [
        { id: "mine", lead_id: "lead-1", user_id: "me", user_name: "Me", note_type: "opr", content: "my note", created_at: "2026-12-01T00:00:00Z" },
        { id: "theirs", lead_id: "lead-1", user_id: "admin", user_name: "Admin", note_type: "opr", content: "admin note", created_at: "2026-12-02T00:00:00Z" },
      ], error: null }),
    };
    return query;
  },
} }));
vi.mock("@/lib/realtime", () => ({ realtimeBus: new EventTarget(), relayTableToBus: () => () => {} }));

beforeEach(() => {
  state.role = "opr";
  state.profile = { full_name: "Me" };
  state.inserts = [];
  state.updates = [];
  state.insertError = null;
  toastError.mockClear();
  sessionStorage.clear();
});
afterEach(() => cleanup());

async function renderThread(noteType: "opr" | "general" = "opr") {
  render(<NoteThread leadId="lead-1" noteType={noteType} label="Notes" />);
  await screen.findByText("admin note");
}

async function send(text: string) {
  fireEvent.change(screen.getByPlaceholderText("Add a note..."), { target: { value: text } });
  await act(async () => { fireEvent.click(screen.getByLabelText("Send note")); });
}

describe("OPR Notes access", () => {
  it.each(["opr", "opr_admin"] as const)("lets %s add a note by default", async (role) => {
    state.role = role;
    await renderThread();
    await send("on my way");
    expect(state.inserts).toEqual([expect.objectContaining({ lead_id: "lead-1", user_id: "me", note_type: "opr", content: "on my way" })]);
    expect(toastError).not.toHaveBeenCalled();
  });

  it("lets an operator edit their own note but not someone else's", async () => {
    await renderThread();
    expect(screen.getAllByTitle("Edit")).toHaveLength(1);
    fireEvent.click(screen.getByTitle("Edit"));
    fireEvent.change(screen.getByDisplayValue("my note"), { target: { value: "my corrected note" } });
    await act(async () => { fireEvent.click(screen.getByLabelText("Save note")); });
    expect(state.updates).toEqual([{ id: "mine", content: "my corrected note" }]);
  });

  it.each(["opr", "opr_admin"] as const)("is view-only for %s when switched off", async (role) => {
    state.role = role;
    state.profile = { full_name: "Me", can_write_opr_notes: false };
    await renderThread();
    expect(screen.getByText("my note")).toBeInTheDocument();
    expect(screen.queryByPlaceholderText("Add a note...")).toBeNull();
    expect(screen.queryByTitle("Edit")).toBeNull();
    expect(screen.getByText(/view-only/)).toBeInTheDocument();
  });

  it.each(["admin", "processor"] as const)("never limits %s, whatever the flag says", async (role) => {
    state.role = role;
    state.profile = { full_name: "Me", can_write_opr_notes: false };
    await renderThread();
    expect(screen.getByPlaceholderText("Add a note...")).toBeInTheDocument();
  });

  it("does not affect other threads when switched off", async () => {
    state.profile = { full_name: "Me", can_write_opr_notes: false };
    await renderThread("general");
    expect(screen.getByPlaceholderText("Add a note...")).toBeInTheDocument();
  });

  it("reports a refused save and keeps the typed text", async () => {
    state.insertError = { message: "row-level security" };
    await renderThread();
    await send("keep me");
    expect(toastError).toHaveBeenCalledWith("Failed to add note: row-level security");
    expect(screen.getByDisplayValue("keep me")).toBeInTheDocument();
  });
});
