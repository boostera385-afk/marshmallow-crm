import { toast } from "sonner";
import { Switch } from "@/components/ui/switch";
import { useCustomerMoodSwitch } from "@/hooks/useCustomerMood";

/** Admin: turn AI reading of customer moods on or off (it uses AI credits). */
export function CustomerMoodSwitch() {
  const { query, change } = useCustomerMoodSwitch();
  return (
    <div className="flex items-center justify-between gap-4 rounded-xl border border-border bg-card p-4">
      <div>
        <label htmlFor="customer-mood-switch" className="text-sm font-semibold text-foreground">AI Customer Mood</label>
        <p className="mt-0.5 text-xs text-muted-foreground">
          {query.isError ? "Unavailable until the Customer Mood database update is applied."
            : "AI reads new customer texts every 5 minutes. When off, moods already shown stay and can still be set by hand."}
        </p>
      </div>
      <Switch
        id="customer-mood-switch" checked={query.data ?? false} disabled={query.data === undefined || change.isPending}
        onCheckedChange={(enabled) => change.mutate(enabled, {
          onSuccess: (on) => toast.success(`AI Customer Mood is ${on ? "on" : "off"}`),
          onError: () => toast.error("Could not change AI Customer Mood. Try again."),
        })}
      />
    </div>
  );
}
