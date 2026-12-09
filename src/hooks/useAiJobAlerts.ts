import { useCallback, useEffect, useRef, useState } from "react";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/contexts/AuthContext";
import { readActiveAlerts, type ActiveAlert } from "@/lib/active-alerts";
import { subscribeToNotifications } from "@/lib/realtime";
import { useSharedRefresh } from "@/hooks/useCrossTab";
import { useRealtimeAwareInterval, useRealtimeReconnect } from "@/lib/realtime-health";
import { buildAiJobAlertItems, isAiJobAlertKind, type AiJobAlertItem, type AiJobAlertLead } from "@/lib/ai-job-alerts";

// Same cadence as the other pop-ups so their reads share one batched query.
const POLL_MS = 20000;

interface AiJobAlertRead { alerts: ActiveAlert[]; leads: AiJobAlertLead[] }

/**
 * Unread AI Job in Progress alerts for Admin and Processor (technician chats are
 * hidden from CS Admin and CS). One tab per browser reads and polls; realtime
 * delivers new and closed alerts, the poll is the safety net.
 */
export function useAiJobAlerts() {
  const { user, role, fullyAuthenticated } = useAuth();
  const eligible = (role === "admin" || role === "processor") && Boolean(user) && fullyAuthenticated;
  const [items, setItems] = useState<AiJobAlertItem[]>([]);
  // Dismissed here but whose `read` write may not have landed: a poll in that
  // window must not bring the card back.
  const dismissed = useRef<Set<string>>(new Set());

  const sharedKey = user && eligible ? `notifications:ai-job-status:${user.id}` : null;
  const read = useCallback(async (): Promise<AiJobAlertRead> => {
    if (!user) return { alerts: [], leads: [] };
    const [suggestions, payments] = await Promise.all([
      readActiveAlerts(user.id, user.created_at, "ai_job_suggestion"),
      readActiveAlerts(user.id, user.created_at, "ai_payment_pending"),
    ]);
    const alerts = [...suggestions, ...payments];
    const leadIds = [...new Set(alerts.map((alert) => alert.lead_id).filter((id): id is string => Boolean(id)))];
    if (!leadIds.length) return { alerts, leads: [] };
    const { data, error } = await supabase.from("leads").select("id, job_id, customer_name, status, tech_name, service_type").in("id", leadIds);
    // Without lead details the alert still shows its own message; a move is not offered.
    return { alerts, leads: error ? [] : (data ?? []) as AiJobAlertLead[] };
  }, [user]);
  const apply = useCallback(({ alerts, leads }: AiJobAlertRead) => setItems(buildAiJobAlertItems(alerts, leads, dismissed.current)), []);
  const { refresh, isOwner } = useSharedRefresh(sharedKey, read, apply);
  const pollMs = useRealtimeAwareInterval(POLL_MS);
  useRealtimeReconnect(() => { void refresh(); }, eligible && isOwner);

  useEffect(() => {
    if (!eligible) { setItems([]); return; }
    void refresh();
  }, [eligible, refresh]);
  useEffect(() => {
    if (!eligible || !isOwner) return;
    const timer = setInterval(() => { void refresh(); }, pollMs);
    return () => clearInterval(timer);
  }, [eligible, isOwner, pollMs, refresh]);
  useEffect(() => {
    if (!user || !eligible) return;
    // New alerts and alerts the server closed (lead moved on) both refresh.
    return subscribeToNotifications(user.id, (payload) => {
      const row = (payload.new ?? payload.old) as { kind?: string | null } | null;
      if (isAiJobAlertKind(row?.kind)) void refresh();
    });
  }, [user, eligible, refresh]);

  const markRead = useCallback(async (ids: string[]) => {
    if (!ids.length) return;
    ids.forEach((id) => dismissed.current.add(id));
    const gone = new Set(ids);
    setItems((previous) => previous.filter((item) => !item.notificationIds.some((id) => gone.has(id))));
    await supabase.from("notifications").update({ read: true }).in("id", ids);
  }, []);

  return { eligible, items, markRead, refresh };
}
