import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

/** Removing a saved photo, and a missing file, on the lead details page. */
const state = vi.hoisted(() => ({
  previewUrl: "https://example.test/thumb.jpg",
  deletePhotos: vi.fn(),
  canSign: vi.fn(),
  markBroken: vi.fn(),
  toastError: vi.fn(),
}));

vi.mock("@/integrations/supabase/client", () => {
  const lead = { id: "lead-1", job_id: "LD-SYN1", status: "needs_quote", customer_name: "Synthetic Customer", customer_phone: "5550100000", created_by: "cs-1" };
  const builder = (table: string) => {
    const proxy: unknown = new Proxy(function noop() {}, {
      get(_target, prop) {
        if (prop === "then") {
          const data = table === "leads" ? lead : table === "lead_photos" ? [{ id: "p1", photo_url: "lead-1/a.jpg" }] : null;
          return (resolve: (v: unknown) => unknown) => Promise.resolve({ data, error: null, count: 0 }).then(resolve);
        }
        return () => proxy;
      },
    });
    return proxy;
  };
  const channel = () => { const ch = { on: () => ch, subscribe: () => ch, unsubscribe: () => Promise.resolve() }; return ch; };
  return { supabase: { from: builder, rpc: () => builder("rpc"), channel, removeChannel: () => Promise.resolve(),
    functions: { invoke: () => Promise.resolve({ data: null, error: null }) } } };
});
vi.mock("@/contexts/AuthContext", () => {
  const user = { id: "proc-1", email: "proc@example.test" };
  return { useAuth: () => ({ user, role: "processor", profile: { full_name: "Synthetic Processor" }, canAccess: () => true }) };
});
vi.mock("@/lib/lead-photos", () => ({ deleteLeadPhotos: state.deletePhotos, canSignLeadPhoto: state.canSign, PHOTO_DELETE_BLOCKED_MESSAGE: "blocked" }));
vi.mock("@/lib/storage", () => ({
  getSignedUrls: async (paths: string[]) => paths.map(() => state.previewUrl),
  getSignedUrl: async (path: string) => path,
  areTransformsBroken: () => false, markTransformsBroken: state.markBroken, onTransformsBroken: () => () => {},
}));
vi.mock("@/hooks/useDuplicatePhoneCheck", () => ({ useDuplicatePhoneCheck: () => ({ isDuplicate: false, duplicateLeadName: null, checking: false }) }));
vi.mock("@/hooks/useNearbyUrgentLeads", () => ({ useNearbyUrgentLeads: () => [] }));
vi.mock("sonner", () => ({ toast: { error: state.toastError, success: vi.fn(), info: vi.fn(), warning: vi.fn() } }));
const Null = () => null;
for (const path of [
  "@/components/leads/QuoPhoneTrigger", "@/components/leads/NoteThread", "@/components/leads/NearbyUrgentLeads",
  "@/components/leads/LeadTagControl", "@/components/leads/CopyLeadButton", "@/components/leads/CheckTemplateButton",
  "@/components/leads/CompleteLeadCopyButton", "@/components/leads/CxUpdateRequestButton", "@/components/leads/TechUpdateRequestButton", "@/components/leads/TechnicianDelayAlertButton",
  "@/components/leads/ReminderButton", "@/components/leads/LeadPhotoActions", "@/components/leads/PaymentDialog",
  "@/components/leads/ImageLightbox", "@/components/leads/CancellationRequestSheet", "@/components/leads/CancellationRequestPanel",
  "@/components/leads/UrgentAICheckDialog", "@/components/leads/LeadCoverageBadge", "@/components/leads/MultiDateTimePicker",
  "@/components/leads/NumberNameCombobox", "@/components/leads/NearbyAreasList",
]) vi.doMock(path, () => ({ default: Null }));
vi.mock("@/components/service-combobox", () => ({ ServiceCombobox: () => null }));

const { default: LeadDetailPage } = await import("./LeadDetailPage");

const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 20)); });
const photo = () => document.querySelector<HTMLImageElement>(`img[src="${state.previewUrl}"]`);
const mount = async () => {
  render(<MemoryRouter initialEntries={["/leads/lead-1"]}><Routes><Route path="/leads/:id" element={<LeadDetailPage />} /></Routes></MemoryRouter>);
  await settle();
  expect(photo()).not.toBeNull();
};
const clickRemove = async () => { fireEvent.click(photo()!.parentElement!.querySelector("button")!); await settle(); };

beforeEach(() => {
  vi.clearAllMocks();
  state.previewUrl = "https://example.test/thumb.jpg";
  state.canSign.mockResolvedValue(true);
});
afterEach(cleanup);

it("hides the photo once it is really removed", async () => {
  state.deletePhotos.mockResolvedValue({ removed: ["lead-1/a.jpg"], blocked: [] });
  await mount();
  await clickRemove();
  expect(state.deletePhotos).toHaveBeenCalledWith("lead-1", ["lead-1/a.jpg"]);
  expect(photo()).toBeNull();
  expect(state.toastError).not.toHaveBeenCalled();
});

it("keeps the photo and explains why when removal is not allowed", async () => {
  state.deletePhotos.mockResolvedValue({ removed: [], blocked: ["lead-1/a.jpg"] });
  await mount();
  await clickRemove();
  expect(photo()).not.toBeNull();
  expect(state.toastError).toHaveBeenCalledWith("blocked");
});

it("keeps the photo and reports an error when removal fails", async () => {
  const log = vi.spyOn(console, "error").mockImplementation(() => {});
  state.deletePhotos.mockRejectedValue(new Error("network"));
  await mount();
  await clickRemove();
  expect(photo()).not.toBeNull();
  expect(state.toastError).toHaveBeenCalledWith("Couldn't remove the photo. Please try again.");
  log.mockRestore();
});

it("a missing file does not turn thumbnails off; a real transform failure still does", async () => {
  await mount();
  state.canSign.mockResolvedValue(false);
  fireEvent.error(photo()!);
  await settle();
  expect(state.markBroken).not.toHaveBeenCalled();
  state.canSign.mockResolvedValue(true);
  fireEvent.error(photo()!);
  await settle();
  expect(state.markBroken).toHaveBeenCalledTimes(1);
});

it("an unsigned preview is known to be missing without another request", async () => {
  state.previewUrl = "lead-1/a.jpg";
  await mount();
  fireEvent.error(photo()!);
  await settle();
  expect(state.canSign).not.toHaveBeenCalled();
  expect(state.markBroken).not.toHaveBeenCalled();
});
