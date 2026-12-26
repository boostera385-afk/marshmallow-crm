import { afterEach, describe, expect, it, vi, beforeEach } from "vitest";
import { toast } from "sonner";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { Lead } from "@/types";
import CopyLeadButton from "./CopyLeadButton";

const state = vi.hoisted(() => ({ role: "processor" as string, writeText: vi.fn(), dbFrom: vi.fn() }));

vi.mock("@/contexts/AuthContext", () => ({ useAuth: () => ({ role: state.role, user: { id: "synthetic" } }) }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn() } }));
vi.mock("@/integrations/supabase/client", () => ({ supabase: { from: state.dbFrom, rpc: state.dbFrom } }));

const quotedLead = {
  id: "lead-1",
  customer_name: "Synthetic Customer",
  customer_phone: "555-0100",
  address: "1 Test St",
  service_details: "Fix sink",
  scheduled_date: null,
  scheduled_time_start: null,
  scheduled_time_end: null,
  reference_name: null,
  terms: "quoted",
  labor_amount: 300,
  material_amount: 100,
  for_you_amount: 250,
  for_us_amount: 150,
  quote: null,
} as unknown as Lead;

async function openAndCopy(lead: Lead) {
  const client = new QueryClient();
  state.writeText.mockClear();
  render(<QueryClientProvider client={client}><CopyLeadButton lead={lead} /></QueryClientProvider>);
  fireEvent.click(screen.getByRole("button", { name: /Copy Technician Message/ }));
  fireEvent.click(screen.getByRole("button", { name: /Copy to Clipboard/ }));
  await waitFor(() => expect(state.writeText).toHaveBeenCalled());
  return String(state.writeText.mock.calls.at(-1)?.[0] ?? "");
}

describe("CopyLeadButton original wording by terms", () => {
  beforeEach(() => {
    state.writeText.mockReset();
    state.dbFrom.mockReset();
    Object.assign(navigator, { clipboard: { writeText: state.writeText } });
  });

  it("copies the Quoted Job format", async () => {
    state.role = "processor";
    const copied = await openAndCopy(quotedLead);
    expect(copied).toContain("Customer is agreed to pay $300 total labor + $100 for Parts or Material.\nYou Agreed on the Terms:\nFor You: $250 from Labor\nFor Us: $150 from Labor\n\nJob Scheduled for: TBD");
  });

  it.each(["customer_service", "cs_admin", "opr", "admin"])("gives %s the same quoted message", async (role) => {
    state.role = "processor";
    const expected = await openAndCopy(quotedLead);
    cleanup();
    state.role = role;
    expect(await openAndCopy(quotedLead)).toBe(expected);
    expect(expected).toContain("For You: $250 from Labor");
  });

  it("copies the Free Estimate format with labor percentages", async () => {
    state.role = "admin";
    const copied = await openAndCopy({ ...quotedLead, terms: "free_estimate", for_you_labor_percent: 60, for_us_labor_percent: 40 } as Lead);
    expect(copied).toContain("FREE ESTIMATE VISIT\n\nYou Agreed on the Terms:\nFor You: 60% from Labor\nFor Us: 40% from Labor\n\nFREE ESTIMATE VISIT Scheduled for: TBD");
    expect(copied).toContain("FREE ESTIMATE VISIT Scheduled for: TBD");
    expect(copied).not.toContain("agreed to pay");
  });

  it("uses the built-in messages when saved templates cannot be read", async () => {
    state.role = "admin";
    state.dbFrom.mockImplementation(() => ({
      select: () => ({ in: async () => ({ data: null, error: { message: "relation does not exist" } }) }),
    }));
    expect(await openAndCopy(quotedLead)).toContain("Customer is agreed to pay $300 total labor");
    await waitFor(() => expect(state.dbFrom).toHaveBeenCalledWith("message_templates"));
    fireEvent.click(screen.getByRole("button", { name: /Copy to Clipboard|Copied!/ }));
    expect(String(state.writeText.mock.calls.at(-1)?.[0])).toContain("Customer is agreed to pay $300 total labor");
    cleanup();
    expect(await openAndCopy({ ...quotedLead, terms: null } as Lead)).toContain("Job Scheduled for: Not scheduled");
  });

  it("uses the admin-saved template for the lead's terms, for every role", async () => {
    state.role = "customer_service";
    state.dbFrom.mockImplementation(() => ({
      select: () => ({
        in: async () => ({
          data: [
            { key: "technician_message_quoted", template: "EDITED QUOTED {customer_name} ${labor_amount_or_zero}" },
            { key: "check_template", template: "not used here" },
          ],
          error: null,
        }),
      }),
    }));
    const client = new QueryClient();
    render(<QueryClientProvider client={client}><CopyLeadButton lead={quotedLead} /></QueryClientProvider>);
    fireEvent.click(screen.getByRole("button", { name: /Copy Technician Message/ }));
    await waitFor(() => expect(screen.getByDisplayValue("EDITED QUOTED Synthetic Customer $300")).toBeTruthy());
    fireEvent.click(screen.getByRole("button", { name: /Copy to Clipboard/ }));
    await waitFor(() => expect(state.writeText).toHaveBeenLastCalledWith("EDITED QUOTED Synthetic Customer $300"));
    cleanup();
    // A lead with no terms still uses the (unsaved) built-in standard message.
    expect(await openAndCopy({ ...quotedLead, terms: null } as Lead)).toContain("Job Scheduled for: Not scheduled");
  });
});

describe("Customer # series", () => {
  const techLead = { ...quotedLead, terms: null, tech_name: "Synthetic Tech", tech_number: "(555) 010-0001",
    scheduled_date: "2099-11-09", scheduled_time_start: "09:00:00", scheduled_time_end: "11:00:00" } as unknown as Lead;
  const saved = { tech_series_number: 5, tech_message_schedule: { date: "2099-11-09", start: "09:00", end: "11:00", at: "2026-12-26T00:00:00Z", by_name: "P" }, duplicate_job_ids: [] };
  let suggest: () => Promise<unknown>;
  let save: () => Promise<unknown>;
  const saves = () => state.dbFrom.mock.calls.filter(([name]) => name === "save_tech_series");

  beforeEach(() => {
    state.role = "processor";
    state.writeText.mockReset();
    state.dbFrom.mockReset();
    vi.mocked(toast.success).mockClear(); vi.mocked(toast.error).mockClear(); vi.mocked(toast.warning).mockClear();
    Object.assign(navigator, { clipboard: { writeText: state.writeText } });
    suggest = async () => ({ data: { source: "next", number: 5, used: [{ number: 4, job_id: "LD-OTHER" }] }, error: null });
    save = async () => ({ data: saved, error: null });
    state.dbFrom.mockImplementation((name: string) => name === "suggest_tech_series" ? suggest()
      : name === "save_tech_series" ? save()
      : { select: () => ({ in: async () => ({ data: [], error: null }) }) });
  });
  afterEach(cleanup);

  function open(lead: Lead, savedLead?: Lead) {
    const onSeriesSaved = vi.fn();
    render(<QueryClientProvider client={new QueryClient()}><CopyLeadButton lead={lead} savedLead={savedLead} onSeriesSaved={onSeriesSaved} /></QueryClientProvider>);
    fireEvent.click(screen.getByRole("button", { name: /Copy Technician Message/ }));
    return onSeriesSaved;
  }
  const copyAndSave = () => fireEvent.click(screen.getByRole("button", { name: "Copy & save #" }));

  it("suggests the next number, copies it, and saves it with the schedule in the message", async () => {
    const onSeriesSaved = open(techLead);
    await waitFor(() => expect(screen.getByLabelText("Customer #")).toHaveValue("5"));
    copyAndSave();
    await waitFor(() => expect(onSeriesSaved).toHaveBeenCalledWith({ tech_series_number: 5, tech_message_schedule: saved.tech_message_schedule }));
    const message = String(state.writeText.mock.calls[0][0]);
    expect(message).toContain("*Customer #5*");
    expect(message).toContain("Job Scheduled for: MONDAY 9th November between 9:00am-11:00am");
    expect(saves()).toEqual([["save_tech_series", { p_lead_id: "lead-1", p_number: 5, p_tech_number: "(555) 010-0001",
      p_date: "2099-11-09", p_start: "09:00:00", p_end: "11:00:00" }]]);
  });

  it("does not replace a number typed before the suggestion arrives", async () => {
    let answer: (value: unknown) => void = () => {};
    suggest = () => new Promise((resolve) => { answer = resolve; });
    open(techLead);
    fireEvent.change(screen.getByLabelText("Customer #"), { target: { value: "#12" } });
    answer({ data: { source: "next", number: 5, used: [] }, error: null });
    await waitFor(() => expect(screen.queryByText(/Finding/)).not.toBeInTheDocument());
    expect(screen.getByLabelText("Customer #")).toHaveValue("#12");
    copyAndSave();
    await waitFor(() => expect(saves()[0][1]).toMatchObject({ p_number: 12 }));
    expect(String(state.writeText.mock.calls[0][0])).toContain("*Customer #12*");
  });

  it("keeps the copy and says the number was not saved when saving fails", async () => {
    save = async () => ({ data: null, error: { message: "backend down" } });
    const onSeriesSaved = open(techLead);
    await waitFor(() => expect(screen.getByLabelText("Customer #")).toHaveValue("5"));
    copyAndSave();
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith("Message copied, but Customer #5 was not saved: backend down"));
    expect(state.writeText).toHaveBeenCalledOnce();
    expect(onSeriesSaved).not.toHaveBeenCalled();
  });

  it("saves nothing when the clipboard is blocked", async () => {
    state.writeText.mockRejectedValue(new Error("denied"));
    open(techLead);
    await waitFor(() => expect(screen.getByLabelText("Customer #")).toHaveValue("5"));
    copyAndSave();
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith("Could not copy the message. Nothing was saved."));
    expect(saves()).toHaveLength(0);
  });

  it("warns about a duplicate but allows it, and saves once on a double click", async () => {
    open(techLead);
    await waitFor(() => expect(screen.getByLabelText("Customer #")).toHaveValue("5"));
    fireEvent.change(screen.getByLabelText("Customer #"), { target: { value: "4" } });
    expect(screen.getByRole("status")).toHaveTextContent("already has #4 on LD-OTHER");
    save = async () => ({ data: { ...saved, tech_series_number: 4, duplicate_job_ids: ["LD-OTHER"] }, error: null });
    copyAndSave(); copyAndSave();
    await waitFor(() => expect(toast.warning).toHaveBeenCalled());
    expect(saves()).toHaveLength(1);
  });

  it("blocks copying a schedule that is not saved on the lead", async () => {
    open(techLead, { ...techLead, scheduled_time_start: "10:00:00" } as Lead);
    expect(screen.getByRole("status")).toHaveTextContent("Save the lead first");
    expect(screen.getByRole("button", { name: /Copy to Clipboard/ })).toBeDisabled();
  });

  it("accepts the same saved details in another format", async () => {
    open(techLead, { ...techLead, tech_number: "+15550100001", scheduled_time_start: "09:00", scheduled_time_end: "11:00" } as Lead);
    await waitFor(() => expect(screen.getByRole("button", { name: "Copy & save #" })).toBeEnabled());
  });

  it("refuses text that is not a number", async () => {
    open(techLead);
    fireEvent.change(screen.getByLabelText("Customer #"), { target: { value: "5A" } });
    expect(screen.getByRole("button", { name: /Copy to Clipboard/ })).toBeDisabled();
  });

  it.each(["customer_service", "cs_admin", "opr", "opr_admin"])("%s copies as before without reading or saving numbers", async (role) => {
    state.role = role;
    open(techLead);
    fireEvent.change(screen.getByLabelText("Customer #"), { target: { value: "3" } });
    fireEvent.click(screen.getByRole("button", { name: /Copy to Clipboard/ }));
    await waitFor(() => expect(state.writeText).toHaveBeenCalledOnce());
    expect(state.dbFrom.mock.calls.filter(([name]) => /tech_series/.test(name))).toHaveLength(0);
  });
});
