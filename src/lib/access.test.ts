import { describe, expect, it } from "vitest";
import { canAccessNavItem, canAddLeadViaExtension, canOpenAnalytics, canAddManualLead, canEditOthersProcessorNotes,
  canWriteOprNotes, canReactToProcessorNotes, canDeleteTechnicians, canSeeTechDetails, canViewLeadCoverageAnalytics, getDefaultNavAccess } from "@/lib/access";
import type { NavigationPermission } from "@/types";

describe("cancellation request navigation access", () => {
  it.each(["admin", "processor", "cs_admin"] as const)("is always visible to %s", (role) => {
    const deniedOverride = [{ nav_section: "cancellation_requests", allowed: false }] as NavigationPermission[];

    expect(getDefaultNavAccess(role).has("cancellation_requests")).toBe(true);
    expect(canAccessNavItem(role, "cancellation_requests", deniedOverride)).toBe(true);
  });

  // Operators were narrowed to All Leads only in "set default nav access for opr to only all leads".
  it("is not part of the Operator default navigation", () => {
    expect(getDefaultNavAccess("opr").has("cancellation_requests")).toBe(false);
    expect(canAccessNavItem("opr", "cancellation_requests")).toBe(false);
  });

  it("remains hidden from roles outside the requested audience", () => {
    expect(canAccessNavItem("customer_service", "cancellation_requests")).toBe(false);
    expect(canAccessNavItem(null, "cancellation_requests")).toBe(false);
  });
});

describe("quo monitor navigation access", () => {
  it("is visible to admin by default", () => {
    expect(getDefaultNavAccess("admin").has("quo_monitor")).toBe(true);
    expect(canAccessNavItem("admin", "quo_monitor")).toBe(true);
  });

  it.each(["processor", "customer_service", "opr"] as const)("is hidden from %s", (role) => {
    expect(getDefaultNavAccess(role).has("quo_monitor")).toBe(false);
    expect(canAccessNavItem(role, "quo_monitor")).toBe(false);
  });

  it("denies navigation entirely when the user has no valid role", () => {
    expect(canAccessNavItem(null, "quo_monitor")).toBe(false);
    expect(canAccessNavItem(null, "leads")).toBe(false);
  });

  it("respects per-user navigation overrides for quo monitor", () => {
    const allowedOverride = [{ nav_section: "quo_monitor", allowed: true }] as NavigationPermission[];

    expect(canAccessNavItem("processor", "quo_monitor", allowedOverride)).toBe(true);
    expect(canAccessNavItem("customer_service", "quo_monitor", allowedOverride)).toBe(true);
  });
});

describe("technician details", () => {
  it("are hidden from CS Admins", () => {
    expect(canSeeTechDetails("cs_admin")).toBe(false);
  });

  it("stay visible to everyone else", () => {
    for (const role of ["admin", "processor", "customer_service", "opr"] as const) {
      expect(canSeeTechDetails(role)).toBe(true);
    }
  });
});

describe("lead coverage and source analytics", () => {
  it("is available to Admin, and to CS Admin only with the Analytics grant", () => {
    expect(canViewLeadCoverageAnalytics("admin", true)).toBe(true);
    expect(canViewLeadCoverageAnalytics("cs_admin", true)).toBe(true);
    expect(canViewLeadCoverageAnalytics("cs_admin", false)).toBe(false);
  });
  it("stays closed to every other role, even with the Analytics grant", () => {
    for (const role of ["processor", "customer_service", "opr", "opr_admin", null, undefined] as const) {
      expect(canViewLeadCoverageAnalytics(role, true)).toBe(false);
    }
  });
});

describe("CS Team Performance access", () => {
  const granted = [{ nav_section: "cs_team_performance", allowed: true }] as NavigationPermission[];
  it("is Admin-only by default and grantable per user on its own", () => {
    expect(canAccessNavItem("admin", "cs_team_performance")).toBe(true);
    for (const role of ["processor", "customer_service", "cs_admin", "opr", "opr_admin"] as const) {
      expect(canAccessNavItem(role, "cs_team_performance")).toBe(false);
      expect(canAccessNavItem(role, "cs_team_performance", granted)).toBe(true);
    }
    expect(canAccessNavItem("customer_service", "cs_team_performance", [{ nav_section: "cs_team_performance", allowed: false }] as NavigationPermission[])).toBe(false);
  });
  it("opens Analytics with either grant, and an Analytics grant does not grant the team-wide section", () => {
    const can = (permissions: NavigationPermission[]) => (item: string) => canAccessNavItem("customer_service", item, permissions);
    expect(canOpenAnalytics(can(granted))).toBe(true);
    expect(canOpenAnalytics(can([{ nav_section: "analytics", allowed: true }] as NavigationPermission[]))).toBe(true);
    expect(can([{ nav_section: "analytics", allowed: true }] as NavigationPermission[])("cs_team_performance")).toBe(false);
    expect(canOpenAnalytics(can([]))).toBe(false);
  });
});

describe("quote approval navigation access", () => {
  it.each(["customer_service", "cs_admin"] as const)("is visible to %s by default", (role) => {
    expect(getDefaultNavAccess(role).has("quote_approval_requests")).toBe(true);
    expect(canAccessNavItem(role, "quote_approval_requests")).toBe(true);
  });

  it("respects an admin-managed deny override", () => {
    const deniedOverride = [{ nav_section: "quote_approval_requests", allowed: false }] as NavigationPermission[];

    expect(canAccessNavItem("customer_service", "quote_approval_requests", deniedOverride)).toBe(false);
    expect(canAccessNavItem("cs_admin", "quote_approval_requests", deniedOverride)).toBe(false);
  });

  it("can be granted to another non-admin role", () => {
    const allowedOverride = [{ nav_section: "quote_approval_requests", allowed: true }] as NavigationPermission[];

    expect(canAccessNavItem("processor", "quote_approval_requests", allowedOverride)).toBe(true);
  });
});

describe("AI Assistance (CS missed-lead tracker) navigation access", () => {
  it("is in the default navigation of the CS team and visible to them", () => {
    for (const role of ["cs_admin", "customer_service"] as const) {
      expect(getDefaultNavAccess(role).has("ai_assistance")).toBe(true);
      expect(canAccessNavItem(role, "ai_assistance")).toBe(true);
    }
  });

  it("is always visible to admin", () => {
    expect(canAccessNavItem("admin", "ai_assistance")).toBe(true);
  });

  it("is hidden from non-CS roles, by default", () => {
    for (const role of ["processor", "opr", "opr_admin"] as const) {
      expect(getDefaultNavAccess(role).has("ai_assistance")).toBe(false);
      expect(canAccessNavItem(role, "ai_assistance")).toBe(false);
    }
    expect(canAccessNavItem(null, "ai_assistance")).toBe(false);
  });

  it("is NOT grantable to non-CS roles via a navigation override", () => {
    const allowedOverride = [{ nav_section: "ai_assistance", allowed: true }] as NavigationPermission[];
    expect(canAccessNavItem("processor", "ai_assistance", allowedOverride)).toBe(false);
    expect(canAccessNavItem("opr", "ai_assistance", allowedOverride)).toBe(false);
  });

  it("cannot be revoked from the CS team via a deny override (gate wins)", () => {
    const deniedOverride = [{ nav_section: "ai_assistance", allowed: false }] as NavigationPermission[];
    expect(canAccessNavItem("cs_admin", "ai_assistance", deniedOverride)).toBe(true);
    expect(canAccessNavItem("customer_service", "ai_assistance", deniedOverride)).toBe(true);
  });
});

describe("OPR Admin inheritance", () => {
  it("has the same default navigation as OPR", () => {
    expect([...getDefaultNavAccess("opr_admin")]).toEqual([...getDefaultNavAccess("opr")]);
  });

  it("allows OPR Admin, but not regular OPR, to delete technicians", () => {
    expect(canDeleteTechnicians("opr_admin")).toBe(true);
    expect(canDeleteTechnicians("opr")).toBe(false);
  });
});

describe("manual lead addition", () => {
  const granted = { can_add_manual_leads: true };
  const notGranted = { can_add_manual_leads: false };

  it("always allows admin and cs_admin, without needing a profile", () => {
    expect(canAddManualLead("admin", null)).toBe(true);
    expect(canAddManualLead("admin", notGranted)).toBe(true);
    expect(canAddManualLead("cs_admin", null)).toBe(true);
    expect(canAddManualLead("cs_admin", notGranted)).toBe(true);
  });

  it("denies customer_service until the flag is granted", () => {
    expect(canAddManualLead("customer_service", notGranted)).toBe(false);
    expect(canAddManualLead("customer_service", null)).toBe(false);
    expect(canAddManualLead("customer_service", undefined)).toBe(false);
    expect(canAddManualLead("customer_service", granted)).toBe(true);
  });

  it("never applies to roles that do not add leads", () => {
    expect(canAddManualLead("processor", granted)).toBe(false);
    expect(canAddManualLead("opr", granted)).toBe(false);
    expect(canAddManualLead("opr_admin", granted)).toBe(false);
  });

  it("denies an unauthenticated caller", () => {
    expect(canAddManualLead(null)).toBe(false);
    expect(canAddManualLead(undefined, granted)).toBe(false);
  });
});

describe("add lead via extension", () => {
  const granted = { can_add_manual_leads: true };
  const notGranted = { can_add_manual_leads: false };

  it("is offered to a customer_service user without the manual grant", () => {
    expect(canAddLeadViaExtension("customer_service", notGranted)).toBe(true);
    expect(canAddLeadViaExtension("customer_service", null)).toBe(true);
    expect(canAddLeadViaExtension("customer_service", undefined)).toBe(true);
  });

  it("is not offered once that user can add leads manually", () => {
    expect(canAddLeadViaExtension("customer_service", granted)).toBe(false);
    expect(canAddLeadViaExtension("admin", notGranted)).toBe(false);
    expect(canAddLeadViaExtension("cs_admin", notGranted)).toBe(false);
  });

  // The reported bug: these roles do not add leads by either route, yet the
  // button fell out of the "cannot add manually" branch and showed for them.
  it("is never offered to roles that do not add leads", () => {
    expect(canAddLeadViaExtension("processor", notGranted)).toBe(false);
    expect(canAddLeadViaExtension("opr", notGranted)).toBe(false);
    expect(canAddLeadViaExtension("opr_admin", notGranted)).toBe(false);
    expect(canAddLeadViaExtension(null)).toBe(false);
  });
});

describe("Edit Processor Notes grant", () => {
  it("allows admin always and a processor only with the grant", () => {
    expect(canEditOthersProcessorNotes("admin", null)).toBe(true);
    expect(canEditOthersProcessorNotes("processor", { can_edit_processor_notes: true })).toBe(true);
    expect(canEditOthersProcessorNotes("processor", { can_edit_processor_notes: false })).toBe(false);
    expect(canEditOthersProcessorNotes("processor", null)).toBe(false);
  });

  it("never applies to other roles, even if the flag is set", () => {
    for (const role of ["customer_service", "cs_admin", "opr", "opr_admin"] as const) {
      expect(canEditOthersProcessorNotes(role, { can_edit_processor_notes: true })).toBe(false);
    }
    expect(canEditOthersProcessorNotes(null, { can_edit_processor_notes: true })).toBe(false);
  });
});

describe("OPR Notes access", () => {
  it("is on by default for both operator roles and off only when switched off", () => {
    for (const role of ["opr", "opr_admin"] as const) {
      expect(canWriteOprNotes(role, null)).toBe(true);
      expect(canWriteOprNotes(role, {})).toBe(true);
      expect(canWriteOprNotes(role, { can_write_opr_notes: true })).toBe(true);
      expect(canWriteOprNotes(role, { can_write_opr_notes: false })).toBe(false);
    }
  });

  it("always allows admin and processor, never CS roles", () => {
    expect(canWriteOprNotes("admin", { can_write_opr_notes: false })).toBe(true);
    expect(canWriteOprNotes("processor", { can_write_opr_notes: false })).toBe(true);
    for (const role of ["customer_service", "cs_admin", null] as const) {
      expect(canWriteOprNotes(role, { can_write_opr_notes: true })).toBe(false);
    }
  });
});

describe("canReactToProcessorNotes", () => {
  it("allows processor and admin only", () => {
    expect(canReactToProcessorNotes("processor")).toBe(true);
    expect(canReactToProcessorNotes("admin")).toBe(true);
    for (const r of ["customer_service", "cs_admin", "opr", "opr_admin", null, undefined] as const) {
      expect(canReactToProcessorNotes(r)).toBe(false);
    }
  });
});

describe("AI Tech Status feature access", () => {
  const grant = (allowed: boolean): NavigationPermission[] => [{ id: "p", user_id: "u", nav_section: "tech_status", allowed }];

  it("is on for Admin and Processor by default and off for other roles", () => {
    expect(canAccessNavItem("admin", "tech_status")).toBe(true);
    expect(canAccessNavItem("processor", "tech_status")).toBe(true);
    for (const role of ["customer_service", "opr", "opr_admin"] as const) {
      expect(canAccessNavItem(role, "tech_status")).toBe(false);
    }
  });

  it("can be granted to another role, or switched off for a Processor", () => {
    expect(canAccessNavItem("customer_service", "tech_status", grant(true))).toBe(true);
    expect(canAccessNavItem("processor", "tech_status", grant(false))).toBe(false);
  });

  it("is never available to CS Admin, who cannot see tech details", () => {
    expect(canAccessNavItem("cs_admin", "tech_status", grant(true))).toBe(false);
  });
});

describe("Customer Mood feature access", () => {
  const grant = (allowed: boolean): NavigationPermission[] => [{ id: "p", user_id: "u", nav_section: "customer_mood", allowed }];

  it("is on for Admin and CS Admin by default, grantable to CS and Processor", () => {
    expect(canAccessNavItem("admin", "customer_mood")).toBe(true);
    expect(canAccessNavItem("cs_admin", "customer_mood")).toBe(true);
    expect(canAccessNavItem("cs_admin", "customer_mood", grant(false))).toBe(false);
    for (const role of ["customer_service", "processor"] as const) {
      expect(canAccessNavItem(role, "customer_mood")).toBe(false);
      expect(canAccessNavItem(role, "customer_mood", grant(true))).toBe(true);
    }
  });

  it("is never available to Operators, who cannot read leads directly", () => {
    for (const role of ["opr", "opr_admin"] as const) expect(canAccessNavItem(role, "customer_mood", grant(true))).toBe(false);
  });
});
