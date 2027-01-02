import { useState } from "react";
import { AlarmClock, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useAuth } from "@/contexts/AuthContext";
import { useTechnicianDelay, useTechnicianDelayActions, useTechnicianDelayHistory } from "@/hooks/useTechnicianDelay";
import { formatDateTime } from "@/lib/date-time-format";
import { canManageDelayAlert, canSeeDelayAlert, DELAY_LEAD_STATUSES, DELAY_REASON_LABEL, DELAY_STATUS_LABEL, secondsToSend, type DelayAlert } from "@/lib/technician-delay";
import { cn } from "@/lib/utils";

interface Props { leadId: string; status: string; techName?: string | null; techNumber?: string | null; className?: string }

const ON = "border-red-500/60 bg-red-500/10 text-red-700 hover:bg-red-500/15 hover:text-red-700 dark:text-red-300 dark:hover:text-red-300";

function AlertDetails({ alert }: { alert: DelayAlert }) {
  const seconds = secondsToSend(alert);
  return (
    <div className="space-y-1 rounded-xl border border-border p-3 text-sm">
      <p className="font-semibold text-foreground">{alert.status && DELAY_STATUS_LABEL[alert.status]}{alert.reason && ` · ${DELAY_REASON_LABEL[alert.reason]}`}</p>
      {alert.quote && <p className="break-words border-l-2 border-border pl-2 italic text-foreground">“{alert.quote}”</p>}
      {alert.note && <p className="text-foreground">{alert.note}</p>}
      <ul className="text-xs text-muted-foreground">
        {alert.complaint_at && <li>Customer wrote {formatDateTime(alert.complaint_at)}{alert.complaint_count > 1 && ` (${alert.complaint_count} times)`}</li>}
        {alert.sent_at && <li>Texted {alert.tech_name || "the technician"} {formatDateTime(alert.sent_at)}{seconds !== null && ` (${seconds} seconds later)`}</li>}
        {alert.delivered_at && <li>Delivered {formatDateTime(alert.delivered_at)}</li>}
        {alert.tech_replied_at && <li>Technician replied {formatDateTime(alert.tech_replied_at)}</li>}
      </ul>
    </div>
  );
}

/** Turns red by itself when a waiting customer's text alerted the technician. Admin / Processor can also send it by hand. */
export default function TechnicianDelayAlertButton({ leadId, status, techName, techNumber, className }: Props) {
  const { role } = useAuth();
  const manage = canManageDelayAlert(role);
  const shown = canSeeDelayAlert(role) && DELAY_LEAD_STATUSES.includes(status);
  const [open, setOpen] = useState(false);
  const { data: alert, isPending, isError } = useTechnicianDelay(leadId, shown);
  const history = useTechnicianDelayHistory(leadId, open && manage);
  const { send, resolve } = useTechnicianDelayActions(leadId);

  if (!shown || isPending || isError) return null;
  if (!manage) {
    return alert ? (
      <span className={cn("inline-flex items-center gap-1.5 rounded-xl border px-3 py-1.5 text-xs font-semibold", ON)}>
        <AlarmClock className="h-4 w-4 shrink-0" aria-hidden="true" /> Technician Delay Alert on
      </span>
    ) : null;
  }

  const busy = send.isPending || resolve.isPending;
  const past = (history.data ?? []).filter((item) => item.id !== alert?.id);
  const onError = (error: Error) => { toast.error(error.message); };

  return (
    <>
      <Button
        type="button" variant="outline" size="sm" aria-pressed={Boolean(alert)}
        className={cn("h-10 gap-1.5 rounded-xl px-3", className, alert && ON)}
        onClick={(event) => { event.stopPropagation(); setOpen(true); }}
      >
        <AlarmClock className="h-4 w-4 shrink-0" aria-hidden="true" />
        <span className="truncate">{alert?.status ? `Technician Delay Alert: ${DELAY_STATUS_LABEL[alert.status]}` : "Technician Delay Alert"}</span>
      </Button>
      <Dialog open={open} onOpenChange={(next) => { if (!busy) setOpen(next); }}>
        <DialogContent className="max-h-[85vh] overflow-y-auto" onClick={(event) => event.stopPropagation()}>
          <DialogHeader>
            <DialogTitle>Technician Delay Alert</DialogTitle>
            <DialogDescription>
              {alert ? "This alert is on. It turns off when the job moves on, the technician changes, or you resolve it."
                : "Turns on by itself when the customer texts that they are still waiting. You can also send it now."}
            </DialogDescription>
          </DialogHeader>
          {alert && <AlertDetails alert={alert} />}
          {past.length > 0 && (
            <section aria-label="Earlier alerts" className="space-y-2">
              <h3 className="text-xs font-semibold text-muted-foreground">Earlier alerts</h3>
              {past.map((item) => <AlertDetails key={item.id} alert={item} />)}
            </section>
          )}
          {history.isError && <p role="alert" className="text-xs text-destructive">Earlier alerts could not be loaded.</p>}
          {!techNumber && <p className="text-sm text-muted-foreground">Add the technician's phone to this job to send the alert.</p>}
          <DialogFooter>
            <Button variant="outline" disabled={busy} onClick={() => setOpen(false)}>Close</Button>
            {alert && (
              <Button variant="outline" disabled={busy} onClick={() => resolve.mutate(alert.id, { onSuccess: () => { toast.success("Alert resolved"); setOpen(false); }, onError })}>
                {resolve.isPending && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />} Resolve
              </Button>
            )}
            <Button disabled={busy || !techNumber} onClick={() => send.mutate(undefined, { onSuccess: () => toast.success("Alert is on. Sending the text."), onError })}>
              {send.isPending && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />} Text {techName || "technician"} now
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
