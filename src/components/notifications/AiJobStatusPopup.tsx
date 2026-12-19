import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { useQueryClient } from "@tanstack/react-query";
import { motion, AnimatePresence } from "framer-motion";
import { AlertTriangle, ArrowUpRight, CheckCircle2, Sparkles, Wrench, X } from "lucide-react";
import { toast } from "sonner";
import { useAiJobAlerts } from "@/hooks/useAiJobAlerts";
import { acceptJobStartSuggestion, JOB_START_TARGET_LABELS, rejectJobStartResult } from "@/lib/job-start-monitor";
import { isApprovalAlert, suggestionTarget, type AiJobAlertItem } from "@/lib/ai-job-alerts";
import { useNotificationPopupSlot } from "./popup-slot";

const COPY: Record<AiJobAlertItem["kind"], { label: string; heading: string }> = {
  ai_conversate_suggestion: { label: "AI approval · Tech Conversate Cx", heading: "Technician and customer talked. Check it and approve" },
  ai_tech_conversate: { label: "AI moved to Tech Conversate Cx", heading: "Technician and customer both say they talked" },
  ai_job_suggestion: { label: "AI approval · Job in Progress", heading: "The work has started. Check it and approve" },
  ai_payment_suggestion: { label: "AI approval · Payment Pending", heading: "Technician says the job is completed. Check it and approve" },
  ai_payment_pending: { label: "AI moved to Payment Pending", heading: "Technician says the job is completed" },
  ai_job_delayed: { label: "AI flag · Job delayed", heading: "Emergency or delay reported. Nothing was moved — check and reschedule if needed" },
};

/** The AI marker, the same look as the lead-card badge. */
function AiTag() {
  return (
    <span className="inline-flex shrink-0 items-center gap-0.5 rounded-full border border-violet-500/40 bg-violet-500/10 px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wide text-violet-700 dark:text-violet-300">
      <Sparkles className="h-2.5 w-2.5" aria-hidden="true" />
      AI
    </span>
  );
}

/**
 * AI Job in Progress pop-up (AI approvers: chosen Admins and every Processor): an
 * approval to check and move (Tech Conversate Cx, Job in Progress, Payment Pending),
 * a job the AI moved, or a job delayed by an emergency. One card at a time, newest
 * first. Moving is still a person's decision, checked again by the server.
 */
export default function AiJobStatusPopup() {
  const { eligible, items, markRead, refresh } = useAiJobAlerts();
  const navigate = useNavigate();
  const client = useQueryClient();
  const [moving, setMoving] = useState(false);
  const [rejecting, setRejecting] = useState(false);
  const visible = useNotificationPopupSlot("aiJobStatus", eligible && items.length > 0);
  if (!visible) return null;

  const item = items[0];
  const copy = COPY[item.kind];
  const target = suggestionTarget(item);
  const canMove = target !== null;
  const targetLabel = target ? JOB_START_TARGET_LABELS[target] : "";
  const delayed = item.kind === "ai_job_delayed";
  const dismiss = () => { void markRead(item.notificationIds); };
  const dismissAll = () => { void markRead(items.flatMap((each) => each.notificationIds)); };
  const openLead = () => {
    void markRead(item.notificationIds);
    if (item.leadId) navigate(`/leads/${item.leadId}`);
  };
  const move = async () => {
    if (moving || !item.leadId || !target) return;
    setMoving(true);
    try {
      // The pop-up sends the target it showed; the server refuses a stale one.
      await acceptJobStartSuggestion(item.leadId, undefined, target);
      toast.success(`${item.jobId ?? item.customerName} moved to ${targetLabel}`);
      void client.invalidateQueries({ queryKey: ["leads"] });
      void client.invalidateQueries({ queryKey: ["lead"] });
      void client.invalidateQueries({ queryKey: ["job-start-monitor"] });
      // The server closes the alert when the lead's status changes; hide it now.
      void markRead(item.notificationIds);
    } catch (error) {
      // Not moved: keep the card so the user can open the lead or dismiss it.
      toast.error(error instanceof Error ? error.message : "Could not move the job. Retry.");
      void refresh();
    } finally {
      setMoving(false);
    }
  };

  // The approver says the AI result is wrong (20261231002800): counted in the AI
  // accuracy score; the job's status is not changed.
  const reject = async () => {
    if (rejecting || moving || !item.leadId) return;
    setRejecting(true);
    try {
      await rejectJobStartResult(item.leadId);
      toast.success(`AI result for ${item.jobId ?? item.customerName} marked wrong. Fix the status by hand if needed.`);
      void client.invalidateQueries({ queryKey: ["job-start-monitor"] });
      void client.invalidateQueries({ queryKey: ["job-start-scorecard"] });
      void markRead(item.notificationIds);
    } catch (error) {
      // Not saved: keep the card so the user can retry, open the lead or dismiss it.
      toast.error(error instanceof Error ? error.message : "Could not save. Retry.");
      void refresh();
    } finally {
      setRejecting(false);
    }
  };

  return (
    <>
      <div className="pointer-events-none fixed inset-0 z-[95] bg-background/60 backdrop-blur-sm" />
      <div className="pointer-events-none fixed inset-0 z-[100] flex items-center justify-center p-4">
        <AnimatePresence initial={false}>
          <motion.section
            key={item.key}
            role="dialog"
            aria-modal="false"
            aria-label={`${copy.label}: ${item.customerName}`}
            initial={{ opacity: 0, scale: 0.92, y: 20 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.95, y: -10, transition: { duration: 0.16 } }}
            transition={{ type: "spring", stiffness: 280, damping: 26 }}
            className={`pointer-events-auto w-full max-w-[540px] overflow-hidden rounded-3xl border-2 bg-card ${delayed
              ? "border-red-500/60 shadow-[0_30px_70px_-15px_rgba(239,68,68,0.35)]"
              : "border-violet-400/60 shadow-[0_30px_70px_-15px_rgba(139,92,246,0.35)]"}`}
          >
            <div className={`h-1.5 w-full bg-gradient-to-r ${delayed ? "from-red-500 via-red-600 to-red-500" : "from-violet-400 via-fuchsia-500 to-indigo-400"}`} />
            <div className="flex items-start gap-4 p-6">
              <div className={`flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl ring-2 ${delayed
                ? "bg-red-500/15 text-red-600 ring-red-400/30 dark:text-red-300"
                : "bg-violet-500/15 text-violet-600 ring-violet-400/30 dark:text-violet-300"}`}>
                {delayed ? <AlertTriangle className="h-6 w-6" aria-hidden="true" />
                  : isApprovalAlert(item.kind) ? <Sparkles className="h-6 w-6" aria-hidden="true" /> : <CheckCircle2 className="h-6 w-6" aria-hidden="true" />}
              </div>
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2">
                  <AiTag />
                  <span className={`text-[13px] font-bold uppercase tracking-wide ${delayed ? "text-red-700 dark:text-red-300" : "text-violet-700 dark:text-violet-300"}`}>{copy.label}</span>
                  {items.length > 1 && <span className="text-xs text-muted-foreground">1 of {items.length}</span>}
                </div>
                <h3 className="mt-1 truncate text-[17px] font-bold text-foreground">{item.customerName}{item.jobId ? ` · ${item.jobId}` : ""}</h3>
                <p className="mt-1 text-sm font-medium text-foreground">{copy.heading}</p>
                <p className="mt-2 rounded-2xl border border-border/60 bg-muted/30 p-3 text-[13px] text-muted-foreground">{item.message}</p>
                {(item.techName || item.serviceType) && (
                  <p className="mt-2 flex items-center gap-2 text-xs text-muted-foreground">
                    <Wrench className="h-3.5 w-3.5 text-violet-500" aria-hidden="true" />
                    {[item.techName ? `Technician: ${item.techName}` : null, item.serviceType].filter(Boolean).join(" · ")}
                  </p>
                )}
                {isApprovalAlert(item.kind) && !canMove && item.leadStatus && (
                  <p role="status" className="mt-2 text-xs text-muted-foreground">This job's status has changed. Nothing to move.</p>
                )}
                <div className="mt-4 flex flex-wrap items-center gap-2.5">
                  {canMove && (
                    <button type="button" disabled={moving || rejecting} onClick={() => { void move(); }}
                      className="inline-flex items-center gap-1.5 rounded-xl bg-violet-600 px-4 py-2 text-[13px] font-semibold text-white shadow-sm transition-all hover:bg-violet-700 disabled:opacity-60">
                      {moving ? "Moving…" : `Move to ${targetLabel}`}
                    </button>
                  )}
                  {item.leadId && (
                    <button type="button" onClick={openLead}
                      className="inline-flex items-center gap-1.5 rounded-xl border border-border bg-background px-4 py-2 text-[13px] font-semibold text-foreground transition-colors hover:bg-muted">
                      Open lead <ArrowUpRight className="h-3.5 w-3.5" aria-hidden="true" />
                    </button>
                  )}
                  {item.leadId && (
                    <button type="button" disabled={moving || rejecting} onClick={() => { void reject(); }}
                      className="inline-flex items-center gap-1.5 rounded-xl border border-border bg-background px-4 py-2 text-[13px] font-semibold text-destructive transition-colors hover:bg-muted disabled:opacity-60">
                      {rejecting ? "Saving…" : "AI is wrong"}
                    </button>
                  )}
                  <button type="button" onClick={dismiss}
                    className="inline-flex items-center gap-1.5 rounded-xl border border-border bg-background px-4 py-2 text-[13px] font-semibold text-foreground transition-colors hover:bg-muted">
                    Dismiss
                  </button>
                  {items.length > 1 && (
                    <button type="button" onClick={dismissAll} className="text-[13px] font-semibold text-muted-foreground underline-offset-2 hover:underline">
                      Dismiss all ({items.length})
                    </button>
                  )}
                </div>
              </div>
              <button type="button" onClick={dismiss} aria-label="Dismiss AI alert"
                className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl text-muted-foreground transition-colors hover:bg-muted hover:text-foreground">
                <X className="h-4 w-4" />
              </button>
            </div>
          </motion.section>
        </AnimatePresence>
      </div>
    </>
  );
}
