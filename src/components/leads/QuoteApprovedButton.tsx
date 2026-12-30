import { useRef, useState } from "react";
import { CheckCircle2 } from "lucide-react";
import { toast } from "sonner";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogHeader, AlertDialogTitle, AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { useAuth } from "@/contexts/AuthContext";
import { STATUS_LABELS } from "@/lib/constants";
import { approvePostVisitQuote, canApprovePostVisitQuote, QUOTE_APPROVED } from "@/lib/post-visit-quote";
import type { Lead, LeadStatus } from "@/types";

interface Props {
  lead: Pick<Lead, "id" | "job_id" | "customer_name" | "status">;
  /** Called once the approval is saved, with the lead's new status. */
  onApproved: (status: LeadStatus) => void;
  className?: string;
}

/** "Quote Approved": moves a visited job whose quote was approved to Quote Approved – Awaiting. */
export default function QuoteApprovedButton({ lead, onApproved, className = "" }: Props) {
  const { user, role, profile } = useAuth();
  const [saving, setSaving] = useState(false);
  const inFlight = useRef(false);

  if (!user || !canApprovePostVisitQuote(role, lead.status)) return null;

  const approve = async () => {
    if (inFlight.current) return;
    inFlight.current = true;
    setSaving(true);
    try {
      await approvePostVisitQuote({ lead, editor: { id: user.id, name: profile?.full_name || user.email || "Unknown user" } });
      toast.success(`Status -> ${STATUS_LABELS[QUOTE_APPROVED]}`);
      onApproved(QUOTE_APPROVED);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "The quote approval was not saved. Please try again.");
    } finally {
      inFlight.current = false;
      setSaving(false);
    }
  };

  return (
    <div className={className} onClick={(event) => event.stopPropagation()}>
      <AlertDialog>
        <AlertDialogTrigger asChild>
          <Button type="button" size="sm" className="h-10 w-full gap-1.5 rounded-[14px] text-[12px]" disabled={saving}>
            <CheckCircle2 className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            {saving ? "Saving..." : "Quote Approved"}
          </Button>
        </AlertDialogTrigger>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Is this quote approved?</AlertDialogTitle>
            <AlertDialogDescription>
              {lead.customer_name || "This lead"} will move to {STATUS_LABELS[QUOTE_APPROVED]} until the job is scheduled.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Go back</AlertDialogCancel>
            <AlertDialogAction onClick={() => { void approve(); }}>Yes, quote approved</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
