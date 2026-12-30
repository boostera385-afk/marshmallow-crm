import { useEffect, useRef, useState, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Skeleton } from "@/components/ui/skeleton";
import { useAuth } from "@/contexts/AuthContext";
import { formatDateTime } from "@/lib/date-time-format";
import { csTagPillClass } from "@/lib/lead-tags";
import { agreedScheduleText, canEditNewScheduleNote, canReadNewScheduleNote, fetchNewScheduleNote, newScheduleWanted, scheduleLines } from "@/lib/new-schedule-note";
import { NEW_SCHEDULE_TAG, requestScheduleRequirementPrompt } from "@/lib/schedule-requirement";
import { CS_TAG_LABELS, type Lead } from "@/types";

const OPEN_DELAY_MS = 150;
const CLOSE_DELAY_MS = 200;

const when = (value: string | null | undefined) =>
  value && !Number.isNaN(Date.parse(value)) ? formatDateTime(value, { dateStyle: "medium", timeStyle: "short" }) : null;

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div>
      <dt className="text-[11px] font-semibold text-muted-foreground">{label}</dt>
      <dd className="break-words text-xs text-foreground">{children}</dd>
    </div>
  );
}

interface Props {
  lead: Pick<Lead, "id" | "customer_name" | "customer_schedule_requirements" | "scheduled_date" | "scheduled_time_start" | "scheduled_time_end">;
  className?: string;
}

/**
 * The "Customer Require New Schedule" tag with its notes: hover, focus-and-press or tap
 * shows the schedule the customer wants, who or what set the tag and when, the note or the
 * customer's own words, and the agreed schedule. Read only when opened, then cached.
 */
export default function NewScheduleTag({ lead, className = "" }: Props) {
  const { user, role } = useAuth();
  const [open, setOpen] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => { if (timer.current) clearTimeout(timer.current); }, []);
  const schedule = (next: boolean, delay: number) => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => setOpen(next), delay);
  };
  const onEnter = () => schedule(true, OPEN_DELAY_MS);
  const onLeave = () => schedule(false, CLOSE_DELAY_MS);

  const { data: note, isLoading, isError } = useQuery({
    queryKey: ["new-schedule-note", user?.id ?? null, lead.id],
    queryFn: () => fetchNewScheduleNote(lead.id),
    enabled: open && Boolean(user?.id) && canReadNewScheduleNote(role),
    staleTime: 10_000,
    retry: 1,
    refetchOnWindowFocus: false,
  });

  const wanted = newScheduleWanted(lead.customer_schedule_requirements, note);
  const agreed = agreedScheduleText(lead);
  const label = CS_TAG_LABELS[NEW_SCHEDULE_TAG];

  const edit = () => {
    setOpen(false);
    requestScheduleRequirementPrompt({
      key: `note:${lead.id}:${Date.now()}`, source: "manual", leadId: lead.id, customerName: lead.customer_name,
      customerSaid: note?.customer_quote ?? null, initialNote: note?.note ?? null, withoutNote: !note,
    });
  };

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          data-tag={NEW_SCHEDULE_TAG}
          aria-label={`${label}. Show schedule notes`}
          onMouseEnter={onEnter}
          onMouseLeave={onLeave}
          onClick={(event) => { event.stopPropagation(); if (timer.current) clearTimeout(timer.current); }}
          className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-semibold focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${csTagPillClass(NEW_SCHEDULE_TAG)} ${className}`}
        >
          📌 {label}
        </button>
      </PopoverTrigger>
      <PopoverContent
        align="start"
        sideOffset={6}
        collisionPadding={12}
        onMouseEnter={onEnter}
        onMouseLeave={onLeave}
        onClick={(event) => event.stopPropagation()}
        onOpenAutoFocus={(event) => event.preventDefault()}
        // Solid, unlike the default glass popover: the card's buttons behind it made the notes hard to read.
        style={{ background: "hsl(var(--popover))" }}
        className="z-[130] w-80 max-w-[calc(100vw-24px)] space-y-3 rounded-2xl p-4 text-left"
        aria-label="New schedule notes"
      >
        <p className="text-[13px] font-semibold text-foreground">{label}</p>
        <dl className="space-y-2.5">
          <Row label="New schedule wanted">
            {wanted.value ? scheduleLines(wanted.value).map((line) => <span key={line} className="block font-semibold">{line}</span>) : "Not added yet"}
            {wanted.earlier && <span className="block text-[11px] text-muted-foreground">Saved before this tag was set. Check it is the new one.</span>}
          </Row>
          {isLoading && (
            <div role="status" aria-label="Loading schedule notes" className="space-y-2">
              <Skeleton className="h-3 w-full" />
              <Skeleton className="h-3 w-4/5" />
            </div>
          )}
          {isError && <p role="status" className="text-xs text-muted-foreground">Who set this tag and its note are unavailable right now.</p>}
          {!isLoading && !isError && note === null && <Row label="Set by">Set before this update, so who and when were not recorded</Row>}
          {note && (
            <>
              {note.source === "ai" && <Row label="AI read">{note.requested_schedule ?? "Day and time not stated"}</Row>}
              <Row label="Set by">{note.source === "ai" ? "AI" : note.set_by_name ?? "Unknown user"} · {when(note.set_at)}</Row>
              {note.customer_quote && (
                <Row label="Customer said">
                  <q className="italic">{note.customer_quote}</q>
                  {when(note.customer_quote_at) && <span className="block text-[11px] text-muted-foreground">{when(note.customer_quote_at)}</span>}
                </Row>
              )}
              {note.note && (
                <Row label="Note">
                  <span className="whitespace-pre-wrap">{note.note}</span>
                  <span className="block text-[11px] text-muted-foreground">{note.note_by_name ?? "Unknown user"} · {when(note.note_at)}</span>
                </Row>
              )}
            </>
          )}
          {agreed && <Row label="Current schedule">{agreed}</Row>}
        </dl>
        {/* Not while the saved note is unknown: saving then could replace it unseen. */}
        {canEditNewScheduleNote(role) && note !== undefined && (
          <button type="button" onClick={edit} className="text-xs font-semibold text-primary underline-offset-2 hover:underline">
            {note ? "Edit date, time or note" : "Edit date and time"}
          </button>
        )}
      </PopoverContent>
    </Popover>
  );
}
