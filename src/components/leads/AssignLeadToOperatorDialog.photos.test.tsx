import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Lead } from "@/lib/constants";

/** A photo that can't be removed is reported, and the assignment still goes through. */
const state = vi.hoisted(() => ({ deletePhotos: vi.fn(), toastError: vi.fn(), inserts: [] as string[] }));

vi.mock("@/integrations/supabase/client", () => {
  const rows: Record<string, unknown[]> = {
    lead_photos: [{ photo_url: "lead-1/a.jpg" }],
    user_roles: [{ user_id: "opr-1" }],
    profiles_public: [{ id: "opr-1", full_name: "Synthetic Operator", email: "opr@example.test", opr_code: "OPR001" }],
    lead_operator_assignments: [],
  };
  const builder = (table: string) => {
    const proxy: unknown = new Proxy(function noop() {}, {
      get(_target, prop) {
        if (prop === "then") return (resolve: (v: unknown) => unknown) => Promise.resolve({ data: rows[table] ?? [], error: null }).then(resolve);
        if (prop === "insert") return () => { state.inserts.push(table); return proxy; };
        return () => proxy;
      },
    });
    return proxy;
  };
  return { supabase: { from: builder, rpc: () => builder("rpc") } };
});
vi.mock("@/contexts/AuthContext", () => {
  const user = { id: "cs-1", email: "cs@example.test" };
  return { useAuth: () => ({ user, role: "customer_service", profile: { full_name: "Synthetic CS" } }) };
});
vi.mock("@/lib/lead-photos", () => ({ deleteLeadPhotos: state.deletePhotos, PHOTO_DELETE_BLOCKED_MESSAGE: "blocked" }));
vi.mock("@/lib/storage", () => ({ getSignedUrls: async (paths: string[]) => paths.map(() => "https://example.test/thumb.jpg") }));
vi.mock("@/lib/activity", () => ({ logActivity: vi.fn(async () => {}) }));
vi.mock("sonner", () => ({ toast: { error: state.toastError, success: vi.fn() } }));
vi.mock("@/components/service-combobox", () => ({ ServiceCombobox: () => null }));
vi.mock("./MultiDateTimePicker", () => ({ default: () => null }));

const { default: AssignLeadToOperatorDialog } = await import("./AssignLeadToOperatorDialog");
const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 30)); });

beforeEach(() => { vi.clearAllMocks(); state.inserts = []; });
afterEach(cleanup);

it.each([
  ["denied", () => state.deletePhotos.mockResolvedValue({ removed: [], blocked: ["lead-1/a.jpg"] }), "blocked"],
  ["failed", () => state.deletePhotos.mockRejectedValue(new Error("network")), "Couldn't remove the selected photos. They are still on the lead."],
])("%s photo removal is reported and the operator is still assigned", async (_name, arrange, message) => {
  const log = vi.spyOn(console, "error").mockImplementation(() => {});
  arrange();
  const onSuccess = vi.fn();
  render(<AssignLeadToOperatorDialog open onOpenChange={vi.fn()} onSuccess={onSuccess}
    lead={{ id: "lead-1", job_id: "LD-SYN1", customer_name: "Synthetic Customer" } as Lead} />);
  await settle();
  fireEvent.click(document.querySelector('img[src="https://example.test/thumb.jpg"]')!.parentElement!.querySelector("button")!);
  fireEvent.click(screen.getByRole("checkbox", { name: "Synthetic Operator" }));
  await settle();
  fireEvent.click(screen.getByRole("button", { name: "Assign (1)" }));
  await settle();
  expect(state.deletePhotos).toHaveBeenCalledWith("lead-1", ["lead-1/a.jpg"]);
  expect(state.toastError).toHaveBeenCalledWith(message);
  expect(state.inserts).toContain("lead_operator_assignments");
  expect(onSuccess).toHaveBeenCalled();
  log.mockRestore();
});
