import type { MouseEvent } from "react";
import type { NavigateFunction } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";

import { currentLeadsListView, leadsReturnPath, openLeadFromClick } from "@/lib/lead-navigation";

const click = (modifiers: { ctrlKey?: boolean; metaKey?: boolean } = {}) =>
  ({
    ctrlKey: false,
    metaKey: false,
    ...modifiers,
  }) as MouseEvent<HTMLElement>;

describe("openLeadFromClick", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("opens the lead in the current tab for a regular click", () => {
    const navigate = vi.fn() as unknown as NavigateFunction;
    const open = vi.spyOn(window, "open").mockImplementation(() => null);

    openLeadFromClick(click(), "lead-123", navigate);

    expect(navigate).toHaveBeenCalledWith("/leads/lead-123");
    expect(open).not.toHaveBeenCalled();
  });

  it("opens the lead in a new tab while Control is held", () => {
    const navigate = vi.fn() as unknown as NavigateFunction;
    const open = vi.spyOn(window, "open").mockImplementation(() => null);

    openLeadFromClick(click({ ctrlKey: true }), "lead-123", navigate);

    expect(open).toHaveBeenCalledWith("/leads/lead-123", "_blank", "noopener,noreferrer");
    expect(navigate).not.toHaveBeenCalled();
  });

  it("supports the Command key on macOS", () => {
    const navigate = vi.fn() as unknown as NavigateFunction;
    const open = vi.spyOn(window, "open").mockImplementation(() => null);

    openLeadFromClick(click({ metaKey: true }), "lead-123", navigate);

    expect(open).toHaveBeenCalledWith("/leads/lead-123", "_blank", "noopener,noreferrer");
    expect(navigate).not.toHaveBeenCalled();
  });
});

describe("returning from a lead to the list view it was opened from", () => {
  it("remembers the list view (status, search) when the lead is opened from it", () => {
    const navigate = vi.fn() as unknown as NavigateFunction;

    openLeadFromClick(click(), "lead-123", navigate, "/leads?status=cancelled&search=Tampa");

    expect(navigate).toHaveBeenCalledWith("/leads/lead-123", { state: { returnTo: "/leads?status=cancelled&search=Tampa" } });
  });

  it("does not attach list state to a new-tab open", () => {
    const navigate = vi.fn() as unknown as NavigateFunction;
    const open = vi.spyOn(window, "open").mockImplementation(() => null);

    openLeadFromClick(click({ ctrlKey: true }), "lead-123", navigate, "/leads?status=cancelled");

    expect(open).toHaveBeenCalledWith("/leads/lead-123", "_blank", "noopener,noreferrer");
    expect(navigate).not.toHaveBeenCalled();
  });

  it("goes back to the remembered filtered view", () => {
    expect(leadsReturnPath({ returnTo: "/leads?status=cancelled" })).toBe("/leads?status=cancelled");
    expect(leadsReturnPath({ returnTo: "/leads?attention=1" })).toBe("/leads?attention=1");
    expect(leadsReturnPath({ returnTo: "/leads" })).toBe("/leads");
  });

  it("falls back to All Leads when the lead was opened from anywhere else", () => {
    expect(leadsReturnPath(null)).toBe("/leads");
    expect(leadsReturnPath(undefined)).toBe("/leads");
    expect(leadsReturnPath({})).toBe("/leads");
    expect(leadsReturnPath({ returnTo: 42 })).toBe("/leads");
  });

  it("never sends the user outside the leads list", () => {
    for (const bad of ["https://evil.example/leads", "//evil.example", "/leads/abc", "/settings", "/leadsX", "/leads?status=x#frag", "javascript:alert(1)"]) {
      expect(leadsReturnPath({ returnTo: bad })).toBe("/leads");
    }
  });
});

describe("currentLeadsListView", () => {
  it("uses the current list address when on the leads list", () => {
    expect(currentLeadsListView({ pathname: "/leads", search: "?status=cancelled", state: null })).toBe("/leads?status=cancelled");
  });

  it("carries the original list view forward from a lead page (lead A -> nearby lead B)", () => {
    expect(currentLeadsListView({ pathname: "/leads/lead-a", search: "", state: { returnTo: "/leads?status=urgent_job" } }))
      .toBe("/leads?status=urgent_job");
  });

  it("falls back to All Leads from a lead page that was not opened from the list", () => {
    expect(currentLeadsListView({ pathname: "/leads/lead-a", search: "", state: null })).toBe("/leads");
  });
});
