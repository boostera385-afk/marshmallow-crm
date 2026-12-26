import { useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { useAuth } from "@/contexts/AuthContext";
import {
  canSaveTechSeries, fetchTechSeriesSuggestion, hasUnsavedMessageDetails, parseSeriesNumber, saveTechSeries, techPhoneKey,
  type SavedTechSeries,
} from "@/lib/tech-series";
import type { Lead } from "@/types";

interface Options {
  lead: Lead;
  /** The stored lead, when `lead` carries form edits that may not be saved yet. */
  savedLead?: Lead | null;
  open: boolean;
  /** Offer the technician's next free number (new message), not only one already given. */
  suggestNext: boolean;
}

/** The Customer # box shared by Copy Technician Message and Reminder. */
export function useTechSeries({ lead, savedLead, open, suggestNext }: Options) {
  const { role, user } = useAuth();
  const queryClient = useQueryClient();
  const canSave = canSaveTechSeries(role);
  const techKey = techPhoneKey(lead.tech_number);
  const unsaved = canSave && Boolean(savedLead) && hasUnsavedMessageDetails(lead, savedLead!);
  // null until the user types, so a late suggestion never replaces their number.
  const [typed, setTyped] = useState<string | null>(null);

  useEffect(() => { if (open) setTyped(null); }, [open, lead.id, techKey]);

  const queryKey = ["tech-series", lead.id, techKey, role, user?.id];
  const { data: suggestion, isError, isFetching } = useQuery({
    queryKey,
    queryFn: () => fetchTechSeriesSuggestion(lead.id),
    enabled: open && canSave && Boolean(techKey) && !unsaved,
    staleTime: 0,
    retry: false,
    refetchOnWindowFocus: false,
  });

  const offered = suggestion && (suggestNext || suggestion.source !== "next") ? suggestion.number : null;
  const value = typed ?? (offered == null ? "" : String(offered));
  const number = parseSeriesNumber(value);
  const invalid = canSave && Boolean(value.trim()) && number === null;
  const duplicateJob = canSave && number !== null
    ? suggestion?.used?.find((job) => job.number === number)?.job_id ?? null
    : null;

  let hint: string | null = null;
  if (canSave) {
    if (unsaved) hint = "The schedule or technician was edited. Save the lead first, then copy.";
    else if (invalid) hint = "Use a number from 1 to 9999.";
    else if (duplicateJob) hint = `This technician already has #${number} on ${duplicateJob}. You can still use it.`;
    else if (!techKey) hint = "Add the technician's phone to the lead to save this number.";
    else if (isError) hint = "Could not load the next number. Type it from the technician's chat.";
    else if (isFetching && !suggestion) hint = "Finding this technician's number...";
    else if (typed === null && suggestion?.source === "saved") hint = "Saved on this job.";
    else if (typed === null && suggestion?.source === "chat") hint = "Already sent to this technician for this customer.";
    else if (typed === null && suggestion?.source === "next" && suggestNext) hint = "Next number for this technician.";
  }

  const willSave = canSave && Boolean(techKey) && number !== null && !unsaved;

  /** Call after the message is copied. A failed save never says the copy failed. */
  const save = async (): Promise<SavedTechSeries | null> => {
    if (!willSave || number === null) return null;
    try {
      const saved = await saveTechSeries(lead, number);
      void queryClient.invalidateQueries({ queryKey: ["tech-series"] });
      void queryClient.invalidateQueries({ queryKey: ["lead", lead.id] });
      if (saved.duplicate_job_ids?.length) {
        toast.warning(`Customer #${number} saved. This technician also has #${number} on ${saved.duplicate_job_ids.join(", ")}.`);
      } else {
        toast.success(`Message copied. Customer #${number} saved.`);
      }
      return saved;
    } catch (error) {
      toast.error(`Message copied, but Customer #${number} was not saved: ${error instanceof Error ? error.message : "please try again"}`);
      return null;
    }
  };

  return { value, setValue: setTyped, hint, blocked: unsaved || invalid, warn: unsaved || invalid || Boolean(duplicateJob), willSave, save };
}
