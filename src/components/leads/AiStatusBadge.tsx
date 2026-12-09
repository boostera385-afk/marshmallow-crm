import { Sparkles } from "lucide-react";
import { aiStatusTitle } from "@/lib/ai-status";

/** Small "AI" marker shown next to a status the AI Job in Progress check set. */
export default function AiStatusBadge({ lead, className = "" }: { lead: { status?: string | null; status_source?: string | null }; className?: string }) {
  const title = aiStatusTitle(lead);
  if (!title) return null;
  return (
    <span
      title={title}
      aria-label={title}
      className={`inline-flex shrink-0 items-center gap-0.5 rounded-full border border-violet-500/40 bg-violet-500/10 px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wide text-violet-700 dark:text-violet-300 ${className}`}
    >
      <Sparkles className="h-2.5 w-2.5" aria-hidden="true" />
      AI
    </span>
  );
}
