import type { RequestStatus } from "@/lib/support-requests";

export const STATUS_TONE: Record<RequestStatus, string> = {
  new: "bg-sky-500/10 text-sky-700 dark:text-sky-300 ring-sky-500/20",
  approved: "bg-violet-500/10 text-violet-700 dark:text-violet-300 ring-violet-500/20",
  in_progress: "bg-amber-500/10 text-amber-700 dark:text-amber-300 ring-amber-500/20",
  done: "bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 ring-emerald-500/20",
  rejected: "bg-muted text-muted-foreground ring-border",
};
