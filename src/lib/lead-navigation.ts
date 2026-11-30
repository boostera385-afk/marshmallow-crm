import type { MouseEvent } from "react";
import type { NavigateFunction } from "react-router-dom";

/** Router state a lead page receives when it was opened from the leads list. */
export type LeadNavigationState = { returnTo?: string };

/**
 * Opens a lead. `returnTo` is the list view the user is on (for example
 * "/leads?status=cancelled"); the lead page sends them back there instead of
 * resetting them to All Leads.
 */
export function openLeadFromClick(
  event: MouseEvent<HTMLElement>,
  leadId: string,
  navigate: NavigateFunction,
  returnTo?: string,
) {
  const leadUrl = `/leads/${leadId}`;

  if (event.ctrlKey || event.metaKey) {
    window.open(leadUrl, "_blank", "noopener,noreferrer");
    return;
  }

  if (returnTo) navigate(leadUrl, { state: { returnTo } satisfies LeadNavigationState });
  else navigate(leadUrl);
}

/**
 * Where the lead page's back action goes: the remembered leads-list view, or
 * plain "/leads". Only the in-app list itself is accepted (never another page, a
 * lead page, or an outside/protocol-relative URL), so router state cannot
 * redirect anywhere else.
 */
export function leadsReturnPath(state: unknown): string {
  const returnTo = (state as LeadNavigationState | null | undefined)?.returnTo;
  if (typeof returnTo === "string" && /^\/leads(\?[^#]*)?$/.test(returnTo)) return returnTo;
  return "/leads";
}

/**
 * The list view to return to when opening a lead from wherever the user is now.
 * On a lead page (`/leads/:id`) that is the list view that page was itself opened
 * from, so list -> lead A -> nearby lead B -> Back still lands on the original
 * filtered list; anywhere else it is the current address (validated on return).
 */
export function currentLeadsListView(location: { pathname: string; search: string; state: unknown }): string {
  if (location.pathname.startsWith("/leads/")) return leadsReturnPath(location.state);
  return `${location.pathname}${location.search}`;
}
