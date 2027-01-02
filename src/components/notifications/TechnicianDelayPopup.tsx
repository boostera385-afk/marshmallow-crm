import { useCallback, useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { AlarmClock, ArrowUpRight } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useAuth } from "@/contexts/AuthContext";
import { useSharedRefresh } from "@/hooks/useCrossTab";
import { supabase } from "@/integrations/supabase/client";
import { isAlertOfKind, readActiveAlerts, type ActiveAlert } from "@/lib/active-alerts";
import { subscribeToNotifications } from "@/lib/realtime";
import { useRealtimeAwareInterval, useRealtimeReconnect } from "@/lib/realtime-health";
import { canManageDelayAlert } from "@/lib/technician-delay";
import { useNotificationPopupSlot } from "./popup-slot";

const KIND = "technician_delay_alert" as const;
// Same cadence as the other pop-ups so their reads share one batched query.
const POLL_MS = 20_000;

/**
 * A delay alert that needs a person (not delivered, before the appointment, unclear job...).
 * Alerts that were texted without a problem never open a pop-up.
 */
export default function TechnicianDelayPopup() {
  const { user, role, fullyAuthenticated } = useAuth();
  const navigate = useNavigate();
  const eligible = canManageDelayAlert(role) && Boolean(user) && fullyAuthenticated;
  const [items, setItems] = useState<ActiveAlert[]>([]);
  // Dismissed here, but the `read` write may not have landed yet.
  const dismissed = useRef<Set<string>>(new Set());

  const read = useCallback(async () => (user ? readActiveAlerts(user.id, user.created_at, KIND) : []), [user]);
  const apply = useCallback((rows: ActiveAlert[]) => setItems(rows.filter((row) => !dismissed.current.has(row.id))), []);
  const { refresh, isOwner } = useSharedRefresh(user && eligible ? `notifications:technician-delay:${user.id}` : null, read, apply);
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
    return subscribeToNotifications(user.id, (payload) => {
      if (isAlertOfKind((payload.new ?? payload.old) as { kind?: string | null } | null, KIND)) void refresh();
    });
  }, [user, eligible, refresh]);

  const visible = useNotificationPopupSlot("technicianDelay", eligible && items.length > 0);
  if (!visible) return null;

  const item = items[0];
  const dismiss = (ids: string[]) => {
    ids.forEach((id) => dismissed.current.add(id));
    setItems((rows) => rows.filter((row) => !ids.includes(row.id)));
    void supabase.from("notifications").update({ read: true }).in("id", ids).then(({ error }) => {
      // Not saved: let the next read bring it back instead of losing it.
      if (error) ids.forEach((id) => dismissed.current.delete(id));
    });
  };

  return (
    <>
      <div className="pointer-events-none fixed inset-0 z-[95] bg-background/60 backdrop-blur-sm" />
      <div className="pointer-events-none fixed inset-0 z-[100] flex items-center justify-center p-4">
        <section role="alertdialog" aria-modal="false" aria-labelledby="technician-delay-title" aria-describedby="technician-delay-message"
          className="pointer-events-auto w-full max-w-[500px] rounded-2xl border-2 border-red-500/60 bg-card p-6 shadow-2xl">
          <div className="flex items-start gap-3">
            <AlarmClock className="mt-0.5 h-6 w-6 shrink-0 text-red-600 dark:text-red-400" aria-hidden="true" />
            <div className="min-w-0 flex-1">
              <h3 id="technician-delay-title" className="text-[17px] font-bold text-foreground">Technician Delay Alert needs you</h3>
              {items.length > 1 && <p className="text-xs text-muted-foreground">1 of {items.length}</p>}
              <p id="technician-delay-message" className="mt-2 break-words text-sm text-foreground">{item.message}</p>
              <div className="mt-4 flex flex-wrap gap-2">
                {item.lead_id && (
                  <Button onClick={() => { dismiss([item.id]); navigate(`/leads/${item.lead_id}`); }}>
                    Open job <ArrowUpRight className="h-4 w-4" aria-hidden="true" />
                  </Button>
                )}
                <Button variant="outline" onClick={() => dismiss([item.id])}>Dismiss</Button>
                {items.length > 1 && <Button variant="ghost" onClick={() => dismiss(items.map((row) => row.id))}>Dismiss all ({items.length})</Button>}
              </div>
            </div>
          </div>
        </section>
      </div>
    </>
  );
}
