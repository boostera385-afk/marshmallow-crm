import { useState } from "react";
import { toast } from "sonner";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { useTechnicianDelaySettings } from "@/hooks/useTechnicianDelay";
import { formatDateTime } from "@/lib/date-time-format";
import { DELAY_ACTION_LABEL, type DelayMode } from "@/lib/technician-delay";

const MODES: { value: DelayMode; label: string; help: string }[] = [
  { value: "off", label: "Off", help: "Customer texts are not checked and nobody is texted." },
  { value: "trial", label: "Trial", help: "AI checks customer texts and records what it would do. Nobody is texted or notified." },
  { value: "on", label: "On", help: "The assigned technician is texted automatically when a customer says they are still waiting." },
];

/** Admin: switch the automatic technician texts, and read what AI decided. */
export function TechnicianDelaySettings() {
  const { query, change } = useTechnicianDelaySettings();
  const [confirmOn, setConfirmOn] = useState(false);
  const [showChecks, setShowChecks] = useState(false);
  const mode = query.data?.mode;
  const set = (next: DelayMode) => change.mutate(next, {
    onSuccess: () => toast.success(`Technician Delay Alert: ${MODES.find((m) => m.value === next)!.label}`),
    onError: () => toast.error("Could not change Technician Delay Alert. Try again."),
  });
  const checks = query.data?.checks ?? [];

  return (
    <div className="space-y-3 rounded-xl border border-border bg-card p-4">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <p id="technician-delay-mode" className="text-sm font-semibold text-foreground">Technician Delay Alert</p>
          <p className="mt-0.5 text-xs text-muted-foreground">
            {query.isError ? "Unavailable until the Technician Delay Alert database update is applied."
              : MODES.find((m) => m.value === mode)?.help ?? "Loading…"}
            {query.data && ` ${query.data.texts_24h} of ${query.data.daily_limit} texts used in 24 hours.`}
          </p>
        </div>
        <div role="group" aria-labelledby="technician-delay-mode" className="flex gap-1">
          {MODES.map((m) => (
            <Button key={m.value} size="sm" variant={mode === m.value ? "default" : "outline"} aria-pressed={mode === m.value}
              disabled={!query.data || change.isPending || mode === m.value}
              onClick={() => (m.value === "on" ? setConfirmOn(true) : set(m.value))}>{m.label}</Button>
          ))}
        </div>
      </div>
      {checks.length > 0 && (
        <Button variant="link" size="sm" className="h-auto p-0 text-xs" aria-expanded={showChecks} onClick={() => setShowChecks((v) => !v)}>
          {showChecks ? "Hide" : "Show"} the last {checks.length} AI checks
        </Button>
      )}
      {showChecks && (
        <ul className="max-h-80 divide-y divide-border overflow-y-auto text-xs">
          {checks.map((check) => (
            <li key={check.id} className="space-y-0.5 py-2">
              <p className="text-foreground"><span className="font-semibold">{check.job_id ?? "Job"}</span> · {DELAY_ACTION_LABEL[check.action] ?? check.action} · {formatDateTime(check.created_at)}</p>
              {check.quote && <p className="break-words italic text-muted-foreground">“{check.quote}”</p>}
            </li>
          ))}
        </ul>
      )}
      <AlertDialog open={confirmOn} onOpenChange={setConfirmOn}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Text technicians automatically?</AlertDialogTitle>
            <AlertDialogDescription>From now on technicians get real texts from your Quo lines, with the customer's name, phone and address, without anyone checking first.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={() => set("on")}>Turn on</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
