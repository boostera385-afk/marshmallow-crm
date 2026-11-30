import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useLocation, useParams } from "react-router-dom";
import { afterEach, describe, expect, it } from "vitest";
import NearbyUrgentLeads from "./NearbyUrgentLeads";
import { leadsReturnPath } from "@/lib/lead-navigation";
import type { ProximityLead } from "@/lib/lead-proximity";

const nearby = [{ id: "lead-b", customer_name: "Nearby Customer", job_id: "J-2", address: "1 Main St" }] as unknown as ProximityLead[];

let opened: { id?: string; back: string } | null = null;
function LeadProbe() {
  const { id } = useParams();
  const location = useLocation();
  opened = { id, back: leadsReturnPath(location.state) };
  return <NearbyUrgentLeads nearby={nearby} />;
}

function ListProbe() {
  return <NearbyUrgentLeads nearby={nearby} />;
}

const renderAt = (entry: string | { pathname: string; search?: string; state?: unknown }) =>
  render(
    <MemoryRouter initialEntries={[entry]}>
      <Routes>
        <Route path="/leads" element={<ListProbe />} />
        <Route path="/leads/:id" element={<LeadProbe />} />
      </Routes>
    </MemoryRouter>,
  );

const openNearbyLead = () => {
  fireEvent.click(screen.getByRole("button", { name: /1 more urgent lead exists in this area/i }));
  fireEvent.click(screen.getByRole("button", { name: /Nearby Customer/ }));
};

afterEach(() => { cleanup(); opened = null; });

describe("Nearby urgent leads: Back returns to the list view", () => {
  it("from a filtered list card, Back from the nearby lead returns to that filtered list", () => {
    renderAt("/leads?status=urgent_job");
    openNearbyLead();
    expect(opened).toEqual({ id: "lead-b", back: "/leads?status=urgent_job" });
  });

  it("from a lead page opened from Cancelled, the nearby lead keeps Back on Cancelled", () => {
    renderAt({ pathname: "/leads/lead-a", state: { returnTo: "/leads?status=cancelled" } });
    expect(opened?.id).toBe("lead-a");
    openNearbyLead();
    expect(opened).toEqual({ id: "lead-b", back: "/leads?status=cancelled" });
  });

  it("from a lead page opened outside the list, Back still goes to All Leads", () => {
    renderAt("/leads/lead-a");
    openNearbyLead();
    expect(opened).toEqual({ id: "lead-b", back: "/leads" });
  });
});
