import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { NEW_SCHEDULE_NOTE_MAX, saveNewScheduleNote } from "@/lib/new-schedule-note";
import { saveScheduleRequirement } from "@/lib/schedule-requirement";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import MultiDateTimePicker from "./MultiDateTimePicker";

interface Props {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  leadId: string;
  customerName: string | null | undefined;
  /** The requirement saved on the lead now; the picker starts from it. */
  initialValue: string | null | undefined;
  editor: { id?: string | null; name: string };
  /** "new-schedule": opened because the customer needs a new schedule. */
  reason?: "edit" | "new-schedule";
  /** The customer's own words, when the AI set the tag. */
  customerSaid?: string | null;
  /** "new-schedule" only: the note already saved for this tag. */
  initialNote?: string | null;
  withoutNote?: boolean;
  onSaved?: (value: string | null) => void;
}

/** Add or update a lead's customer schedule requirement. */
export default function ScheduleRequirementDialog({
  open, onOpenChange, leadId, customerName, initialValue, editor, reason = "edit", customerSaid, initialNote, withoutNote = false, onSaved,
}: Props) {
  const [draft, setDraft] = useState(initialValue ?? "");
  const [note, setNote] = useState(initialNote ?? "");
  const [saving, setSaving] = useState(false);
  const queryClient = useQueryClient();
  const newSchedule = reason === "new-schedule";
  const showNote = newSchedule && !withoutNote;
  const inFlight = useRef(false);

  // Start from the saved value each time the dialog opens.
  useEffect(() => { if (open) setDraft(initialValue ?? ""); }, [open, initialValue]);
  useEffect(() => { if (open) setNote(initialNote ?? ""); }, [open, initialNote]);

  const save = async () => {
    if (inFlight.current) return;
    inFlight.current = true;
    setSaving(true);
    try {
      const { ok, value } = await saveScheduleRequirement({ leadId, value: draft, editor });
      if (!ok) return;
      onSaved?.(value);
      // An untouched note is not written, so it cannot replace one a colleague just added.
      if (showNote && note.trim() !== (initialNote ?? "").trim()) {
        try {
          await saveNewScheduleNote(leadId, note);
        } catch (error) {
          // The schedule is saved; keep the dialog open so the typed note is not lost.
          toast.error(error instanceof Error ? error.message : "The schedule was saved, but the note was not.");
          return;
        } finally {
          void queryClient.invalidateQueries({ queryKey: ["new-schedule-note"] });
        }
      }
      onOpenChange(false);
    } finally {
      inFlight.current = false;
      setSaving(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(next) => { if (!saving) onOpenChange(next); }}>
      <DialogContent className="sm:max-w-[460px]" onClick={(e) => e.stopPropagation()}>
        <DialogHeader>
          <DialogTitle className="text-base">{newSchedule ? "Customer requires a new schedule" : "Customer Schedule Requirement"}</DialogTitle>
          <DialogDescription className="text-xs">
            {newSchedule
              ? `${customerName || "This customer"} needs a new schedule. Add or update the dates and times the customer is available.`
              : `${customerName || "Customer"} - add or remove the dates the customer is available.`}
          </DialogDescription>
        </DialogHeader>

        {customerSaid && (
          <p className="rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-900 dark:text-amber-200">
            Customer said: “{customerSaid}”
          </p>
        )}

        <MultiDateTimePicker value={draft} onChange={setDraft} />

        {showNote && (
          <div className="space-y-1.5">
            <Label htmlFor="new-schedule-note" className="text-xs">Note (optional)</Label>
            <Textarea
              id="new-schedule-note"
              value={note}
              onChange={(event) => setNote(event.target.value)}
              maxLength={NEW_SCHEDULE_NOTE_MAX}
              rows={2}
              placeholder="Why the customer needs a new schedule, or anything the team should know"
              className="text-[13px]"
            />
          </div>
        )}

        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={saving}>
            {newSchedule ? "Later" : "Cancel"}
          </Button>
          <Button onClick={() => { void save(); }} disabled={saving}>
            {saving ? "Saving..." : "Save"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
