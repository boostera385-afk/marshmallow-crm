import { Hash, TriangleAlert } from "lucide-react";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { cn } from "@/lib/utils";
import { formatCopiedSchedule, readCopiedSchedule, scheduleChangedSinceCopy } from "@/lib/tech-series";
import type { Lead } from "@/types";

type SeriesLead = Pick<Lead, "status" | "scheduled_date" | "scheduled_time_start" | "scheduled_time_end" | "tech_series_number" | "tech_message_schedule">;

/** "Customer #5", plus a warning when the schedule changed after the message was copied. */
export function TechSeriesTags({ lead }: { lead: SeriesLead }) {
  if (!lead.tech_series_number) return null;
  const copied = readCopiedSchedule(lead.tech_message_schedule);
  return (
    <>
      <span
        title="This job's number in the technician's chat"
        className="inline-flex items-center gap-0.5 rounded-full border border-amber-500/40 bg-amber-500/10 px-2 py-0.5 text-[10px] font-semibold text-amber-700 dark:text-amber-300"
      >
        Customer <Hash className="-mr-0.5 h-2.5 w-2.5" strokeWidth={2.5} aria-hidden="true" /><span className="sr-only">#</span>{lead.tech_series_number}
      </span>
      {copied && scheduleChangedSinceCopy(lead) && (
        <span
          title={`The technician message said: ${formatCopiedSchedule(copied)}`}
          className="inline-flex items-center gap-1 rounded-full border border-destructive/40 bg-destructive/10 px-2 py-0.5 text-[10px] font-semibold text-destructive"
        >
          <TriangleAlert className="h-3 w-3" aria-hidden="true" />
          Schedule changed, message the technician again
        </span>
      )}
    </>
  );
}

/** Lead page and drawer: the schedule in the last copied technician message. */
export function TechMessageSummary({ lead, className }: { lead: SeriesLead; className?: string }) {
  const copied = readCopiedSchedule(lead.tech_message_schedule);
  if (!lead.tech_series_number || !copied) return null;
  return (
    <div className={cn("rounded-xl border border-border/60 bg-muted/20 px-3 py-2.5 text-[12px]", className)}>
      <div className="flex flex-wrap items-center gap-2"><TechSeriesTags lead={lead} /></div>
      <p className="mt-1.5 text-muted-foreground">
        Schedule in the technician message: <span className="font-medium text-foreground">{formatCopiedSchedule(copied)}</span>
      </p>
      <p className="mt-0.5 text-[11px] text-muted-foreground/70">
        Copied {new Date(copied.at).toLocaleString([], { dateStyle: "medium", timeStyle: "short" })}{copied.by_name ? ` by ${copied.by_name}` : ""}
      </p>
    </div>
  );
}

export function TechSeriesField({ id, value, onChange, hint, warn }: {
  id: string; value: string; onChange: (value: string) => void; hint: string | null; warn: boolean;
}) {
  return (
    <div className="space-y-1.5">
      <Label htmlFor={id} className="text-[11px] font-medium text-muted-foreground/60">Customer #</Label>
      <Input
        id={id}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        placeholder="Enter customer number..."
        aria-describedby={hint ? `${id}-hint` : undefined}
      />
      {hint && (
        <p id={`${id}-hint`} role="status" className={cn("text-[11px]", warn ? "font-medium text-amber-700 dark:text-amber-300" : "text-muted-foreground")}>
          {hint}
        </p>
      )}
    </div>
  );
}
