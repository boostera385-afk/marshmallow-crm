import { useEffect, useState } from "react";
import { Loader2 } from "lucide-react";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { REQUEST_MAX_NOTE, noteIsRequired, type RequestStatus } from "@/lib/support-requests";

export interface ReviewDecision {
  requestId: string;
  ref: number;
  summary: string;
  status: RequestStatus;
  actionLabel: string;
}

interface ReviewDecisionDialogProps {
  decision: ReviewDecision | null;
  pending: boolean;
  onCancel: () => void;
  onConfirm: (note: string) => void;
}

const HINT: Record<RequestStatus, string> = {
  new: "e.g. Reopened: still happening for CS.",
  approved: "e.g. Good idea, we'll start on it this week.",
  in_progress: "e.g. Working on it now. Expected tomorrow.",
  done: "e.g. Fixed. Refresh the CRM to get the update.",
  rejected: "e.g. This already exists: open the lead and use … / Not possible because …",
};

/** Confirms an Admin decision with a comment: required to reject, optional otherwise. */
export default function ReviewDecisionDialog({ decision, pending, onCancel, onConfirm }: ReviewDecisionDialogProps) {
  const [note, setNote] = useState("");
  useEffect(() => { setNote(""); }, [decision?.requestId, decision?.status]);

  const required = decision ? noteIsRequired(decision.status) : false;
  const valid = !required || note.trim().length >= 3;
  const isReject = decision?.status === "rejected";

  return (
    <Dialog open={decision !== null} onOpenChange={(open) => { if (!open && !pending) onCancel(); }}>
      <DialogContent className="sm:max-w-md">
        <form
          className="space-y-4"
          onSubmit={(event) => { event.preventDefault(); if (valid && !pending) onConfirm(note.trim()); }}
        >
          <DialogHeader>
            <DialogTitle>{decision ? `${decision.actionLabel}: request #${decision.ref}` : ""}</DialogTitle>
            <DialogDescription className="line-clamp-2">{decision?.summary}</DialogDescription>
          </DialogHeader>
          <div className="space-y-1.5">
            <Label htmlFor="review-note">
              {isReject ? "Reason for rejecting" : "Comment"}{" "}
              <span className="font-normal text-muted-foreground">{required ? "(required)" : "(optional)"}</span>
            </Label>
            <Textarea
              id="review-note"
              autoFocus
              rows={4}
              maxLength={REQUEST_MAX_NOTE}
              value={note}
              onChange={(event) => setNote(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter" && (event.ctrlKey || event.metaKey) && valid && !pending) {
                  event.preventDefault();
                  onConfirm(note.trim());
                }
              }}
              placeholder={decision ? HINT[decision.status] : ""}
              className="resize-none"
            />
            <p className="text-xs text-muted-foreground">The sender sees this on their request, and it's posted to Slack.</p>
          </div>
          <DialogFooter className="gap-2 sm:gap-0">
            <Button type="button" variant="outline" onClick={onCancel} disabled={pending}>Cancel</Button>
            <Button type="submit" variant={isReject ? "destructive" : "default"} disabled={!valid || pending} className="gap-1.5">
              {pending && <Loader2 className="h-4 w-4 animate-spin" />}
              {decision?.actionLabel ?? "Save"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
