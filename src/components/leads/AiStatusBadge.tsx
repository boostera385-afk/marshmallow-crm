import { useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { ArrowRight, ArrowUpRight, Sparkles } from "lucide-react";
import { format } from "date-fns";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Skeleton } from "@/components/ui/skeleton";
import { AI_STATUS_REASONS, aiMoveQuotes, aiStatusTitle } from "@/lib/ai-status";
import { STATUS_LABELS, type LeadStatus } from "@/lib/constants";
import { useAiStatusDetail } from "@/hooks/useAiStatusDetail";

const OPEN_DELAY_MS = 150;
const CLOSE_DELAY_MS = 200;

const statusLabel = (status: string | null | undefined) =>
  status ? STATUS_LABELS[status as LeadStatus] ?? status.replace(/_/g, " ") : "";

function formatWhen(value: string | null | undefined): string | null {
  if (!value) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : format(date, "MMM d, h:mm a");
}

interface AiStatusBadgeProps {
  lead: { id?: string | null; status?: string | null; status_source?: string | null };
  className?: string;
}

/**
 * The "AI" marker next to a status the AI Job in Progress check set. Hover, focus
 * or tap opens a card saying why: every role sees the short reason; Admin and
 * Processor also see the move, the customer's / technician's words the AI relied
 * on and when (read on first open, then cached).
 */
export default function AiStatusBadge({ lead, className = "" }: AiStatusBadgeProps) {
  const title = aiStatusTitle(lead);
  // Most cards have no AI status: render nothing and start no hooks or reads.
  if (!title || !lead.status) return null;
  return <AiStatusBadgeCard leadId={lead.id ?? null} status={lead.status} title={title} className={className} />;
}

function AiStatusBadgeCard({ leadId, status, title, className }: { leadId: string | null; status: string; title: string; className: string }) {
  const [open, setOpen] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => { if (timer.current) clearTimeout(timer.current); }, []);
  const detail = useAiStatusDetail(leadId, status, open);

  const schedule = (next: boolean, delay: number) => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => setOpen(next), delay);
  };
  // Hover opens it after a short delay and closes it when the pointer leaves both
  // the tag and the card; a tap or Enter/Space toggles it; Escape closes it.
  const onEnter = () => schedule(true, OPEN_DELAY_MS);
  const onLeave = () => schedule(false, CLOSE_DELAY_MS);

  const move = detail.data?.move ?? null;
  const quotes = aiMoveQuotes(move?.message);
  const when = formatWhen(move?.at);
  const lastCheck = detail.data?.last_check ?? null;
  const lastCheckWhen = formatWhen(lastCheck?.checked_at);

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-label={`${title}. Show AI decision details`}
          title={title}
          onMouseEnter={onEnter}
          onMouseLeave={onLeave}
          onClick={(event) => { event.stopPropagation(); if (timer.current) clearTimeout(timer.current); }}
          className={`inline-flex shrink-0 items-center gap-0.5 rounded-full border border-violet-500/40 bg-violet-500/10 px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wide text-violet-700 transition-colors hover:bg-violet-500/20 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-violet-500/60 dark:text-violet-300 ${className}`}
        >
          <Sparkles className="h-2.5 w-2.5" aria-hidden="true" />
          AI
        </button>
      </PopoverTrigger>
      <PopoverContent
        align="end"
        sideOffset={6}
        collisionPadding={12}
        onMouseEnter={onEnter}
        onMouseLeave={onLeave}
        onClick={(event) => event.stopPropagation()}
        onOpenAutoFocus={(event) => event.preventDefault()}
        className="z-[130] w-80 max-w-[calc(100vw-24px)] rounded-2xl border-violet-500/30 p-0"
        aria-label="AI decision"
      >
        <div className="h-1 w-full rounded-t-2xl bg-gradient-to-r from-violet-400 via-fuchsia-500 to-indigo-400" />
        <div className="space-y-3 p-4 text-left">
          <div className="flex items-center gap-2">
            <span className="inline-flex items-center gap-0.5 rounded-full border border-violet-500/40 bg-violet-500/10 px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wide text-violet-700 dark:text-violet-300">
              <Sparkles className="h-2.5 w-2.5" aria-hidden="true" />
              AI
            </span>
            <p className="text-[13px] font-semibold text-foreground">AI decision · {statusLabel(status)}</p>
          </div>

          {move?.status_from && move.status_to && (
            <p className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
              <span>{statusLabel(move.status_from)}</span>
              <ArrowRight className="h-3 w-3" aria-label="to" />
              <span className="font-medium text-foreground">{statusLabel(move.status_to)}</span>
            </p>
          )}

          <p className="text-xs text-foreground"><span className="font-semibold">Why: </span>{AI_STATUS_REASONS[status] ?? title}</p>

          {detail.allowed && detail.isLoading && (
            <div className="space-y-2" aria-label="Loading AI decision details" role="status">
              <Skeleton className="h-3 w-full" />
              <Skeleton className="h-3 w-4/5" />
            </div>
          )}
          {detail.allowed && detail.isError && (
            <p role="status" className="text-xs text-muted-foreground">Details are unavailable right now. The status was set by AI.</p>
          )}
          {detail.allowed && detail.isSuccess && !move && (
            <p role="status" className="text-xs text-muted-foreground">No AI log line was recorded for this status.</p>
          )}
          {quotes.length > 0 && (
            <ul className="space-y-1.5">
              {quotes.map((quote) => (
                <li key={`${quote.speaker}:${quote.text}`} className="rounded-xl border border-border/60 bg-muted/30 px-2.5 py-1.5 text-xs">
                  <span className="font-semibold text-foreground">{quote.speaker} said: </span>
                  <q className="italic text-muted-foreground">{quote.text}</q>
                </li>
              ))}
            </ul>
          )}
          {move && quotes.length === 0 && move.message && (
            <p className="rounded-xl border border-border/60 bg-muted/30 px-2.5 py-1.5 text-xs text-muted-foreground">{move.message}</p>
          )}

          {(when || lastCheckWhen) && (
            <div className="space-y-0.5 text-[11px] text-muted-foreground">
              {when && <p>Moved {when} by {move?.by ?? "AI"} · agreed schedule unchanged</p>}
              {lastCheckWhen && <p>Last AI check {lastCheckWhen}</p>}
            </div>
          )}

          {detail.allowed ? (
            <Link
              to="/notifications"
              onClick={() => setOpen(false)}
              className="inline-flex items-center gap-1 text-xs font-semibold text-violet-700 underline-offset-2 hover:underline dark:text-violet-300"
            >
              Open AI Job in Progress <ArrowUpRight className="h-3 w-3" aria-hidden="true" />
            </Link>
          ) : (
            <p className="text-[11px] text-muted-foreground">Chat details are visible to Admin and Processor.</p>
          )}
        </div>
      </PopoverContent>
    </Popover>
  );
}
