import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Admin choosing Paid on a lead that is awaiting payment approval. The lead
 * already carries the Processor's requested amount; the Admin must approve that
 * request (keeping the amount) instead of being pushed into declining it and
 * re-recording Paid by hand, which is how leads ended up Paid at $1.
 */
const state = vi.hoisted(() => ({
  role: "admin" as string,
  lead: {} as Record<string, unknown>,
  pending: null as null | Record<string, unknown>,
  calls: [] as { fn: string; args: Record<string, unknown> }[],
  reviewError: null as null | Error,
}));

vi.mock("@/integrations/supabase/client", () => {
  const builder = (table: string) => {
    const proxy: unknown = new Proxy(function noop() {}, {
      get(_target, prop) {
        if (prop === "then") {
          const data = table === "leads" ? state.lead : null;
          return (resolve: (v: unknown) => unknown) => Promise.resolve({ data, error: null, count: 0 }).then(resolve);
        }
        return () => proxy;
      },
    });
    return proxy;
  };
  const channel = () => { const ch = { on: () => ch, subscribe: () => ch, unsubscribe: () => Promise.resolve() }; return ch; };
  return { supabase: { from: builder, rpc: () => builder("rpc"), channel, removeChannel: () => Promise.resolve(),
    functions: { invoke: () => Promise.resolve({ data: null, error: null }) },
    storage: { from: () => ({ createSignedUrls: () => Promise.resolve({ data: [], error: null }) }) } } };
});
vi.mock("@/lib/payment-requests", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/payment-requests")>();
  return {
    ...actual,
    findPaymentRequestToApprove: vi.fn(async (role: string, lead: { status: string } | null) =>
      (role === "admin" && lead?.status === "payment_requested" ? state.pending : null)),
    reviewPaymentRequest: vi.fn(async (args: Record<string, unknown>) => {
      state.calls.push({ fn: "review", args });
      if (state.reviewError) throw state.reviewError;
      return { saved: true, id: "req-1", status: "paid" };
    }),
    recordDirectPayment: vi.fn(async (args: Record<string, unknown>) => {
      state.calls.push({ fn: "direct", args });
      return { saved: true, id: "op-1", status: "paid" };
    }),
  };
});
vi.mock("@/contexts/AuthContext", () => {
  const user = { id: "admin-1", email: "admin@example.test" };
  return { useAuth: () => ({ user, role: state.role, profile: { full_name: "Synthetic Admin" }, canAccess: () => true }) };
});
vi.mock("@/lib/lead-updates", () => ({ NO_ROW_UPDATED_MESSAGE: "not applied", updateLeadById: vi.fn(async () => {}) }));
vi.mock("@/lib/activity", () => ({ logActivity: vi.fn(async () => {}) }));
vi.mock("@/lib/lead-address-geocoding", () => ({ geocodeAndPersistLeadAddress: vi.fn(async () => false) }));
vi.mock("@/hooks/useDuplicatePhoneCheck", () => ({ useDuplicatePhoneCheck: () => ({ isDuplicate: false, duplicateLeadName: null, checking: false }) }));
vi.mock("@/hooks/useNearbyUrgentLeads", () => ({ useNearbyUrgentLeads: () => [] }));
vi.mock("sonner", () => ({ toast: { error: vi.fn(), success: vi.fn(), info: vi.fn(), warning: vi.fn() } }));
const Null = () => null;
for (const path of [
  "@/components/leads/QuoPhoneTrigger", "@/components/leads/NoteThread", "@/components/leads/NearbyUrgentLeads",
  "@/components/leads/LeadTagControl", "@/components/leads/CopyLeadButton", "@/components/leads/CheckTemplateButton",
  "@/components/leads/CompleteLeadCopyButton", "@/components/leads/CxUpdateRequestButton", "@/components/leads/TechUpdateRequestButton", "@/components/leads/TechnicianDelayAlertButton",
  "@/components/leads/ReminderButton", "@/components/leads/LeadPhotoActions",
  "@/components/leads/ImageLightbox", "@/components/leads/CancellationRequestSheet", "@/components/leads/CancellationRequestPanel",
  "@/components/leads/UrgentAICheckDialog", "@/components/leads/LeadCoverageBadge", "@/components/leads/MultiDateTimePicker",
  "@/components/leads/NumberNameCombobox", "@/components/leads/NearbyAreasList",
]) vi.doMock(path, () => ({ default: Null }));
vi.mock("@/components/service-combobox", () => ({ ServiceCombobox: () => null }));

// jsdom lacks these; Radix Select calls them when opening.
Element.prototype.scrollIntoView ??= vi.fn();
Element.prototype.hasPointerCapture ??= vi.fn(() => false);
Element.prototype.releasePointerCapture ??= vi.fn();

const { default: LeadDetailPage } = await import("./LeadDetailPage");
const { toast } = await import("sonner");

const baseLead = {
  id: "lead-1", job_id: "LD-SYN1", status: "payment_requested", customer_name: "Synthetic Customer", customer_phone: "5550100000",
  number_name: "Main", service_type: "Plumbing", address: "1 Test St, Miami, FL 33101", latitude: 25.7, longitude: -80.2,
  created_by: "cs-1",
};
const pendingRequest = {
  id: "req-1", lead_id: "lead-1", previous_status: "payment_pending", requested_by: "proc-1", requested_by_role: "processor",
  request_type: "paid", amount: 200, payment_method: "venmo", screenshot_path: null, comment: null, status: "pending", requester_name: "Synthetic Processor",
};

const flush = () => act(async () => { await new Promise((r) => setTimeout(r, 20)); });
const mount = async () => {
  render(<MemoryRouter initialEntries={["/leads/lead-1"]}><Routes><Route path="/leads/:id" element={<LeadDetailPage />} /></Routes></MemoryRouter>);
  await flush();
};
// The status control has no accessible name of its own; it sits under the "Status" label.
// (While a lead awaits payment approval it shows no value: that status is not in the Admin's list.)
const chooseStatus = async (next: string) => {
  const label = screen.getAllByText("Status").find((el) => el.tagName === "LABEL");
  if (!label?.parentElement) throw new Error("No Status field");
  fireEvent.keyDown(within(label.parentElement).getByRole("combobox"), { key: "Enter" });
  await flush();
  fireEvent.click(within(screen.getByRole("listbox")).getByRole("option", { name: next }));
  await flush();
};

beforeEach(() => {
  state.role = "admin"; state.lead = { ...baseLead }; state.pending = { ...pendingRequest };
  state.calls = []; state.reviewError = null;
  vi.mocked(toast.success).mockClear(); vi.mocked(toast.error).mockClear();
});
afterEach(cleanup);

describe("Admin marks a lead Paid while a Processor's payment request is pending", () => {
  it("approves the pending request with its $200 amount instead of asking for a new amount", async () => {
    await mount();
    await chooseStatus("Paid");

    expect(screen.getByRole("dialog", { name: "Approve Paid Request" })).toBeInTheDocument();
    expect(screen.getByLabelText("Requested amount")).toHaveTextContent("$200.00");
    expect(screen.queryByRole("spinbutton")).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Approve & mark Paid" }));
    await flush();

    expect(state.calls).toHaveLength(1);
    expect(state.calls[0].fn).toBe("review");
    expect(state.calls[0].args).toMatchObject({ action: "approved", reviewerRole: "admin", request: { id: "req-1", amount: 200 } });
    expect(toast.success).toHaveBeenCalledWith("Request approved: lead marked Paid ($200.00)");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("keeps the dialog open with the error when the approval fails, and records nothing else", async () => {
    state.reviewError = new Error("This payment request was already reviewed. Refresh the queue.");
    await mount();
    await chooseStatus("Paid");
    fireEvent.click(screen.getByRole("button", { name: "Approve & mark Paid" }));
    await flush();

    expect(state.calls.map((c) => c.fn)).toEqual(["review"]);
    expect(toast.error).toHaveBeenCalledWith("This payment request was already reviewed. Refresh the queue.");
    expect(screen.getByRole("dialog", { name: "Approve Paid Request" })).toBeInTheDocument();
  });

  it("still records a direct payment with the typed amount when no request is waiting", async () => {
    state.lead = { ...baseLead, status: "payment_pending" };
    await mount();
    await chooseStatus("Paid");

    expect(screen.getByRole("dialog", { name: "Paid Confirmation" })).toBeInTheDocument();
    fireEvent.change(screen.getByRole("spinbutton"), { target: { value: "350" } });
    fireEvent.click(screen.getByRole("radio", { name: "Cash App" }));
    fireEvent.click(screen.getByRole("button", { name: "Confirm Paid" }));
    await flush();

    expect(state.calls).toHaveLength(1);
    expect(state.calls[0]).toMatchObject({ fn: "direct", args: { amount: 350, paymentMethod: "cash_app", requestType: "paid" } });
  });
});

describe("recorded payment on the lead page", () => {
  it.each(["paid", "partial_paid"])("shows the saved amount and method read-only on a %s lead", async (status) => {
    // `amount` is the legacy column; it must never stand in for the recorded payment.
    state.lead = { ...baseLead, status, amount: 1, payment_amount: 350, payment_method: "zelle" };
    await mount();
    const box = screen.getByRole("group", { name: "Recorded payment" });
    expect(box).toHaveTextContent("$350.00");
    expect(box).toHaveTextContent("Zelle");
    expect(within(box).queryByRole("spinbutton")).not.toBeInTheDocument();
    expect(screen.queryByText("Amount ($)")).not.toBeInTheDocument();
  });
  it("says so when an old payment has no method, and shows nothing before payment", async () => {
    state.lead = { ...baseLead, status: "paid", payment_amount: 90 };
    await mount();
    expect(screen.getByRole("group", { name: "Recorded payment" })).toHaveTextContent("Method not recorded");
    cleanup();
    state.lead = { ...baseLead, status: "payment_pending" };
    await mount();
    expect(screen.queryByRole("group", { name: "Recorded payment" })).not.toBeInTheDocument();
  });
});
