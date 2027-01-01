import { useEffect, useMemo } from "react";
import { useMutation, useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { useAuth } from "@/contexts/AuthContext";
import { supabase } from "@/integrations/supabase/client";
import { subscribeToTableChanges } from "@/lib/realtime";
import { parseCustomerMood, type CustomerMood, type Mood } from "@/lib/customer-mood";

// lead_customer_moods / set_customer_mood / customer_mood_switch: migration 20261231004200.
// Remove the `as never` casts once src/integrations/supabase/types.ts is regenerated.
const COLUMNS = "lead_id, mood, source, quote, message_at, set_by, updated_at";
const TABLE = "lead_customer_moods";

export const customerMoodKey = (leadId: string) => ["lead-customer-mood", leadId] as const;

function readMoods(leadIds: string[]) {
  return supabase.from(TABLE as never).select(COLUMNS).in("lead_id", leadIds);
}

/** Realtime can deliver late: an older row never replaces a newer one. */
function keepNewest(queryClient: QueryClient, mood: CustomerMood) {
  queryClient.setQueryData<CustomerMood | null>(customerMoodKey(mood.lead_id), (current) =>
    current && Date.parse(current.updated_at) > Date.parse(mood.updated_at) ? current : mood);
}

function followMoods(queryClient: QueryClient, filter?: string) {
  return subscribeToTableChanges<{ new?: unknown }>(TABLE, (payload) => {
    const mood = parseCustomerMood(payload.new);
    if (mood) keepNewest(queryClient, mood);
  }, filter ? { filter } : {});
}

/** One request for a list of lead cards; fills each lead's cache entry and keeps it live. Loads nothing without the permission. */
export function usePrefetchCustomerMoods(leadIds: string[]) {
  const queryClient = useQueryClient();
  const idsKey = useMemo(() => [...new Set(leadIds)].sort().join(","), [leadIds]);
  const enabled = useAuth().canAccess("customer_mood") && idsKey.length > 0;
  const query = useQuery({
    queryKey: ["lead-customer-moods-batch", idsKey],
    enabled,
    queryFn: async () => {
      const ids = idsKey.split(",");
      const { data, error } = await readMoods(ids);
      if (error) throw error;
      const byLead = new Map<string, CustomerMood>();
      for (const row of (data ?? []) as unknown[]) {
        const mood = parseCustomerMood(row);
        if (mood) byLead.set(mood.lead_id, mood);
      }
      for (const id of ids) {
        const mood = byLead.get(id);
        if (mood) keepNewest(queryClient, mood);
        else queryClient.setQueryData(customerMoodKey(id), null);
      }
      return true;
    },
  });
  useEffect(() => (enabled ? followMoods(queryClient) : undefined), [enabled, queryClient]);
  return { isError: query.isError };
}

/**
 * One lead's mood. `prefetched`: the list loads and follows it, so the card only reads the cache.
 * `follow`: keep it live by itself (the full lead page; never one subscription per card).
 */
export function useCustomerMood(leadId: string, { enabled, prefetched = false, follow = false }: { enabled: boolean; prefetched?: boolean; follow?: boolean }) {
  const queryClient = useQueryClient();
  const own = enabled && !prefetched && Boolean(leadId);
  const live = own && follow;
  useEffect(() => (live ? followMoods(queryClient, `lead_id=eq.${leadId}`) : undefined), [live, leadId, queryClient]);
  return useQuery({
    queryKey: customerMoodKey(leadId),
    enabled: own,
    queryFn: async (): Promise<CustomerMood | null> => {
      const { data, error } = await readMoods([leadId]);
      if (error) throw error;
      return parseCustomerMood(((data ?? []) as unknown[])[0]);
    },
  });
}

/** Name of the person who set a mood, asked for only when the menu is open. */
export function useMoodSetterName(userId: string | null) {
  return useQuery({
    queryKey: ["profile-name", userId],
    enabled: Boolean(userId),
    staleTime: 10 * 60_000,
    queryFn: async () => {
      const { data, error } = await supabase.from("profiles_public").select("full_name").eq("id", userId!).maybeSingle();
      if (error) throw error;
      return data?.full_name ?? null;
    },
  });
}

/** Sets a mood by hand; null hands the lead back to AI. Permission and audit are in the database. */
export function useSetCustomerMood(leadId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (mood: Mood | null) => {
      const { data, error } = await supabase.rpc("set_customer_mood" as never, { p_lead_id: leadId, p_mood: mood } as never);
      if (error) throw new Error(error.code === "42501" || error.code === "22023" ? error.message : "Could not save the mood. Try again.");
      return parseCustomerMood(data);
    },
    onSuccess: (saved) => { if (saved) keepNewest(queryClient, saved); },
  });
}

const SWITCH_KEY = ["customer-mood-switch"] as const;

/** Admin: is AI reading moods? */
export function useCustomerMoodSwitch() {
  const queryClient = useQueryClient();
  const call = async (enabled: boolean | null) => {
    const { data, error } = await supabase.rpc("customer_mood_switch" as never, { p_enabled: enabled } as never);
    if (error) throw error;
    return (data as unknown) === true;
  };
  const query = useQuery({ queryKey: SWITCH_KEY, queryFn: () => call(null), retry: false });
  const change = useMutation({ mutationFn: (enabled: boolean) => call(enabled), onSuccess: (value) => queryClient.setQueryData(SWITCH_KEY, value) });
  return { query, change };
}
