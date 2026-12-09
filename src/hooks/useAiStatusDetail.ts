import { useQuery } from "@tanstack/react-query";
import { useAuth } from "@/contexts/AuthContext";
import { fetchAiStatusExplanation } from "@/lib/job-start-monitor";

/** Admin and Processor read the AI's quotes (technician chats are hidden from CS). */
export const canReadAiStatusDetail = (role: string | null | undefined) => role === "admin" || role === "processor";

/**
 * Why the AI set this lead's current status, read only when the AI tag's card is
 * opened and only for Admin and Processor. Keyed by caller, lead and status, so a
 * status change (or another signed-in user) never reuses an old answer; several
 * tags for the same lead share one request.
 */
export function useAiStatusDetail(leadId: string | null | undefined, status: string | null | undefined, open: boolean) {
  const { user, role } = useAuth();
  const allowed = canReadAiStatusDetail(role) && Boolean(user?.id && leadId && status);
  const query = useQuery({
    queryKey: ["ai-status-explain", user?.id ?? null, leadId ?? null, status ?? null],
    queryFn: () => fetchAiStatusExplanation(leadId as string),
    enabled: allowed && open,
    staleTime: 5 * 60 * 1000,
    gcTime: 15 * 60 * 1000,
    retry: 1,
    refetchOnWindowFocus: false,
  });
  return { allowed, ...query };
}
