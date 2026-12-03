import { LEAD_STATUS_CONFIG, type LeadStatus } from "@/types";
import { statusTone } from "@/lib/status-colors";
import { cn } from "@/lib/utils";
import { Sparkles } from "lucide-react";

interface StatusBadgeProps {
  status: LeadStatus;
  size?: "sm" | "md";
  /** Shrink to the parent's width and truncate the label (full label on hover). For table cells. */
  truncate?: boolean;
}

const StatusBadge = ({ status, size = "md", truncate = false }: StatusBadgeProps) => {
  const config = LEAD_STATUS_CONFIG[status];
  if (!config) return null;

  const tone = statusTone(status);
  const isUrgent = status === "urgent_job";

  return (
    <span
      className={cn(
        "inline-flex items-center rounded-full border font-semibold tracking-[-0.01em] transition-colors duration-150",
        tone.badge,
        size === "sm" ? "gap-1.5 px-2.5 py-1 text-[10px]" : "gap-2 px-3 py-1.5 text-[11px]",
        isUrgent && "ring-1 ring-[hsl(var(--status-red)/0.18)]",
        truncate && "max-w-full",
      )}
      title={truncate ? config.label : undefined}
    >
      {isUrgent && size === "md" ? (
        <Sparkles className="h-3 w-3 shrink-0 text-[hsl(var(--status-red))]" />
      ) : (
        <span
          className={cn(
            "lead-status-dot shrink-0 rounded-full",
            tone.dot,
            size === "sm" ? "h-1.5 w-1.5" : "h-2 w-2",
            isUrgent && "shadow-[0_0_10px_hsl(var(--status-red)/0.38)]",
          )}
        />
      )}

      <span className={truncate ? "min-w-0 truncate leading-tight" : "whitespace-nowrap leading-none"}>{config.label}</span>
    </span>
  );
};

export default StatusBadge;
