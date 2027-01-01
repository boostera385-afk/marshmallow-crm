import { Check, Loader2, RotateCcw } from "lucide-react";
import { toast } from "sonner";
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useAuth } from "@/contexts/AuthContext";
import { useCustomerMood, useMoodSetterName, useSetCustomerMood } from "@/hooks/useCustomerMood";
import { useHoverOpen } from "@/hooks/useHoverOpen";
import { canSetCustomerMood, isMoodStale, MOOD_INFO, moodTime, MOODS, type Mood } from "@/lib/customer-mood";
import { formatDateTime } from "@/lib/date-time-format";
import { cn } from "@/lib/utils";
import { CustomerMoodSign } from "./CustomerMoodSign";

interface CustomerMoodControlProps {
  leadId: string;
  /** The list already loads and follows this lead's mood (no per-card request). */
  prefetched?: boolean;
  /** Full lead page: follow this mood live, and offer "Set mood" to Admin / CS Admin when there is none. */
  offerWhenEmpty?: boolean;
}

/** The customer's mood as an animated sign, with their words behind it and, for Admin / CS Admin, a manual choice. */
export function CustomerMoodControl({ leadId, prefetched, offerWhenEmpty = false }: CustomerMoodControlProps) {
  const { role, canAccess } = useAuth();
  const allowed = canAccess("customer_mood");
  const { open, onOpenChange, hoverProps, triggerProps, isHoverOpen } = useHoverOpen();
  const { data, isPending, isError } = useCustomerMood(leadId, { enabled: allowed, prefetched, follow: offerWhenEmpty });
  const setter = useMoodSetterName(open && data?.source === "manual" ? data.set_by : null);
  const setMood = useSetCustomerMood(leadId);
  const canEdit = canSetCustomerMood(role);
  const mood = data?.mood ?? null;

  // A mood is a hint: while loading, after a failed read or with nothing clear, the card stays as it was.
  if (!allowed || isPending || isError || (!mood && !(offerWhenEmpty && canEdit))) return null;

  const stale = Boolean(mood && data && isMoodStale(data));
  const info = mood ? MOOD_INFO[mood] : null;
  const when = mood && data ? formatDateTime(moodTime(data)) : null;
  const heading = info ? `${stale ? "Last known mood" : "Customer mood"}: ${info.label}` : "No clear customer mood yet";

  const choose = (next: Mood | null) => setMood.mutate(next, {
    onSuccess: () => toast.success(next ? `Customer mood set to ${MOOD_INFO[next].label}` : "AI will read the chat again within a few minutes"),
    onError: (error) => toast.error(error.message),
  });

  return (
    <DropdownMenu open={open} onOpenChange={onOpenChange} modal={false}>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          aria-label={`${heading}${data?.source === "manual" ? ", set by hand" : ""}`}
          {...hoverProps}
          onPointerDown={triggerProps.onPointerDown}
          onClick={(event) => { event.stopPropagation(); triggerProps.onClick(event); }}
          className={cn(
            "mood-trigger inline-flex h-5 items-center gap-1 rounded-full border px-1.5 text-[10px] font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
            info ? info.chip : "border-dashed border-muted-foreground/50 text-muted-foreground hover:bg-muted/50",
            stale && "opacity-60",
          )}
        >
          {setMood.isPending ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" /> : mood && <CustomerMoodSign mood={mood} still={stale} className="h-3.5 w-3.5" />}
          {info ? info.label : "Set mood"}
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="start" className="w-64" {...hoverProps}
        onCloseAutoFocus={(event) => { if (isHoverOpen()) event.preventDefault(); }}
        onClick={(event) => event.stopPropagation()}
      >
        <DropdownMenuLabel className="space-y-1">
          <span className="block text-xs font-semibold">{heading}</span>
          {info && <span className="block text-[11px] font-normal text-muted-foreground">{info.meaning}</span>}
          {data?.quote && <span className="block break-words border-l-2 border-border pl-2 text-[11px] font-normal italic text-foreground">“{data.quote}”</span>}
          {when && (
            <span className="block text-[11px] font-normal text-muted-foreground">
              {data?.source === "manual" ? `Set by ${setter.data ?? "hand"} · ${when}` : `AI, from the customer's text · ${when}`}
            </span>
          )}
        </DropdownMenuLabel>
        {canEdit && (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuLabel className="text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">Set by hand</DropdownMenuLabel>
            {MOODS.map((option) => (
              <DropdownMenuItem key={option} disabled={setMood.isPending} onSelect={() => choose(option)} className="mood-trigger gap-2 text-xs">
                <CustomerMoodSign mood={option} />
                {MOOD_INFO[option].label}
                {data?.source === "manual" && mood === option && <Check className="ml-auto h-3.5 w-3.5" aria-label="Selected" />}
              </DropdownMenuItem>
            ))}
            {data?.source === "manual" && (
              <DropdownMenuItem disabled={setMood.isPending} onSelect={() => choose(null)} className="gap-2 text-xs">
                <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" /> Use AI again
              </DropdownMenuItem>
            )}
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
