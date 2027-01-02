import { useEffect } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useAuth } from "@/contexts/AuthContext";
import { supabase } from "@/integrations/supabase/client";
import { subscribeToTableChanges } from "@/lib/realtime";
import { canManageDelayAlert, canSeeDelayAlert, parseDelayAlert, type DelayAlert, type DelayMode, type DelaySettings } from "@/lib/technician-delay";

// technician_delay_alerts and its functions: migration 20261231004500. Remove the
// `as never` casts once src/integrations/supabase/types.ts is regenerated.
const TABLE = "technician_delay_alerts";
const BATCH_MS = 25;
const MAX_IDS = 200;
/** CS Admin has no live rows (technician details are hidden), so the on/off sign is read again. */
const CS_ADMIN_REFRESH_MS = 60_000;

const openKey = (leadId: string) => ["technician-delay", leadId] as const;
const historyKey = (leadId: string) => ["technician-delay-history", leadId] as const;

type Waiter = { leadId: string; resolve: (alert: DelayAlert | null) => void; reject: (error: unknown) => void };
let waiting: Waiter[] = [];

async function readBatch(batch: Waiter[]) {
  try {
    const { data, error } = await supabase.rpc("get_technician_delay_alerts" as never, { p_lead_ids: [...new Set(batch.map((w) => w.leadId))] } as never);
    if (error) throw error;
    const rows = Array.isArray(data) ? (data as unknown[]) : [];
    const byLead = new Map(rows.map(parseDelayAlert).filter((a): a is DelayAlert => a !== null).map((a) => [a.lead_id, a]));
    batch.forEach((w) => w.resolve(byLead.get(w.leadId) ?? null));
  } catch (error) {
    batch.forEach((w) => w.reject(error));
  }
}

/** Cards on one screen ask together: one request for the whole list. */
function readOpenAlert(leadId: string): Promise<DelayAlert | null> {
  return new Promise((resolve, reject) => {
    if (!waiting.length) {
      setTimeout(() => {
        const batch = waiting;
        waiting = [];
        for (let i = 0; i < batch.length; i += MAX_IDS) void readBatch(batch.slice(i, i + MAX_IDS));
      }, BATCH_MS);
    }
    waiting.push({ leadId, resolve, reject });
  });
}

/** The lead's open alert, kept live. Asks for nothing when disabled or without the role. */
export function useTechnicianDelay(leadId: string, enabled: boolean) {
  const { role } = useAuth();
  const queryClient = useQueryClient();
  const active = enabled && Boolean(leadId) && canSeeDelayAlert(role);
  const live = active && canManageDelayAlert(role);
  useEffect(() => {
    if (!live) return;
    // Every card shares this one subscription (see realtime-relay).
    return subscribeToTableChanges<{ new?: { lead_id?: string } }>(TABLE, (payload) => {
      if (payload.new?.lead_id !== leadId) return;
      void queryClient.invalidateQueries({ queryKey: openKey(leadId) });
      void queryClient.invalidateQueries({ queryKey: historyKey(leadId) });
    });
  }, [live, leadId, queryClient]);
  return useQuery({
    queryKey: openKey(leadId), enabled: active, queryFn: () => readOpenAlert(leadId), retry: false,
    refetchInterval: active && !live ? CS_ADMIN_REFRESH_MS : false,
  });
}

/** Past alerts of one lead, read only while the dialog is open. */
export function useTechnicianDelayHistory(leadId: string, open: boolean) {
  return useQuery({
    queryKey: historyKey(leadId), enabled: open,
    queryFn: async () => {
      const { data, error } = await supabase.from(TABLE as never)
        .select("id, lead_id, status, reason, note, quote, complaint_at, complaint_count, tech_name, sent_at, delivered_at, created_at, updated_at")
        .eq("lead_id", leadId).order("created_at", { ascending: false }).limit(10);
      if (error) throw error;
      return ((data ?? []) as unknown[]).map(parseDelayAlert).filter((a): a is DelayAlert => a !== null);
    },
  });
}

// Messages written for staff by our own functions; anything else stays generic.
const staffMessage = (error: { code?: string; message: string }, fallback: string) =>
  error.code === "42501" || error.code === "22023" ? error.message : fallback;

export function useTechnicianDelayActions(leadId: string) {
  const queryClient = useQueryClient();
  const refresh = () => {
    void queryClient.invalidateQueries({ queryKey: openKey(leadId) });
    void queryClient.invalidateQueries({ queryKey: historyKey(leadId) });
  };
  const send = useMutation({
    mutationFn: async () => {
      const { error } = await supabase.rpc("send_technician_delay_alert" as never, { p_lead_id: leadId } as never);
      if (error) throw new Error(staffMessage(error, "Could not send the alert. Try again."));
    },
    onSettled: refresh,
  });
  const resolve = useMutation({
    mutationFn: async (alertId: string) => {
      const { error } = await supabase.rpc("resolve_technician_delay_alert" as never, { p_alert_id: alertId } as never);
      if (error) throw new Error(staffMessage(error, "Could not resolve the alert. Try again."));
    },
    onSettled: refresh,
  });
  return { send, resolve };
}

const SETTINGS_KEY = ["technician-delay-settings"] as const;

/** Admin: Off / Trial / On and the latest AI checks. */
export function useTechnicianDelaySettings() {
  const queryClient = useQueryClient();
  const call = async (mode: DelayMode | null) => {
    const { data, error } = await supabase.rpc("technician_delay_alert_settings" as never, { p_mode: mode } as never);
    if (error) throw error;
    return data as unknown as DelaySettings;
  };
  const query = useQuery({ queryKey: SETTINGS_KEY, queryFn: () => call(null), retry: false });
  const change = useMutation({ mutationFn: (mode: DelayMode) => call(mode), onSuccess: (value) => queryClient.setQueryData(SETTINGS_KEY, value) });
  return { query, change };
}
