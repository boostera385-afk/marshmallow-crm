import { useCallback, useEffect, useRef, useState, type ClipboardEvent, type DragEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { formatDistanceToNow } from "date-fns";
import { Bug, Camera, CheckCircle2, ImagePlus, Loader2, Sparkles, X } from "lucide-react";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/contexts/AuthContext";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Switch } from "@/components/ui/switch";
import { Label } from "@/components/ui/label";
import { cn } from "@/lib/utils";
import { STATUS_TONE } from "@/components/support/status-tone";
import ScreenshotViewer from "@/components/support/ScreenshotViewer";
import {
  REQUEST_MAX_MESSAGE,
  REQUEST_MAX_SCREENSHOTS,
  REQUEST_QUERY_KEY,
  REQUEST_STATUS_LABEL,
  canCaptureScreen,
  captureScreenFrame,
  describeSubmitOutcome,
  imageToDataUrl,
  roleDisplayName,
  submitSupportRequest,
  type RequestKind,
  type RequestStatus,
  type SubmitRequestResult,
} from "@/lib/support-requests";

interface ReportIssueDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  pagePath: string;
  pageTitle?: string;
}

const KIND_OPTIONS: { value: RequestKind; label: string; hint: string; icon: typeof Bug }[] = [
  { value: "issue", label: "Report an issue", hint: "Something is broken, wrong or slow", icon: Bug },
  { value: "feature", label: "Request a feature", hint: "A change or new tool for your work", icon: Sparkles },
];

const PLACEHOLDER: Record<RequestKind, string> = {
  issue: "What went wrong? e.g. \"Saving a lead's schedule shows an error\" — which lead or step, and what you expected.",
  feature: "What would make your work faster? e.g. \"Show the customer's last message on the lead card\".",
};


interface MyRequest { id: string; ref: number; kind: RequestKind; message: string; status: RequestStatus; review_note: string | null; created_at: string }

export default function ReportIssueDialog({ open, onOpenChange, pagePath, pageTitle }: ReportIssueDialogProps) {
  const { user, profile, role } = useAuth();
  const queryClient = useQueryClient();
  const [kind, setKind] = useState<RequestKind>("issue");
  const [message, setMessage] = useState("");
  const [urgent, setUrgent] = useState(false);
  const [screenshots, setScreenshots] = useState<string[]>([]);
  const [capturing, setCapturing] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [sent, setSent] = useState<SubmitRequestResult | null>(null);
  const [preview, setPreview] = useState<number | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const textArea = useRef<HTMLTextAreaElement>(null);
  const userId = user?.id;

  const myRequests = useQuery({
    queryKey: [...REQUEST_QUERY_KEY, "mine", userId],
    enabled: open && Boolean(userId),
    staleTime: 30_000,
    queryFn: async () => {
      const { data, error } = await supabase
        .from("support_requests" as never)
        .select("id, ref, kind, message, status, review_note, created_at")
        .eq("created_by", userId!)
        .order("created_at", { ascending: false })
        .limit(5);
      if (error) throw error;
      return (data ?? []) as unknown as MyRequest[];
    },
  });

  const reset = useCallback(() => {
    setKind("issue");
    setMessage("");
    setUrgent(false);
    setScreenshots([]);
    setSent(null);
  }, []);

  const send = useMutation({
    mutationFn: () => submitSupportRequest({ kind, message, urgent, pagePath, pageTitle, screenshots }),
    onSuccess: (result) => {
      setSent(result);
      void queryClient.invalidateQueries({ queryKey: REQUEST_QUERY_KEY });
    },
    onError: (error) => {
      toast.error("Request not sent", { description: error instanceof Error ? error.message : "Try again." });
    },
  });

  // Reset after a sent request once the dialog has closed.
  useEffect(() => {
    if (!open && sent && !capturing) reset();
  }, [open, sent, capturing, reset]);

  const addImages = useCallback(async (blobs: Blob[]) => {
    const room = REQUEST_MAX_SCREENSHOTS - screenshots.length;
    const images = blobs.filter((blob) => blob.type.startsWith("image/"));
    if (!images.length) return;
    if (room <= 0) {
      toast.info(`You can attach up to ${REQUEST_MAX_SCREENSHOTS} screenshots.`);
      return;
    }
    const converted: string[] = [];
    for (const blob of images.slice(0, room)) {
      try {
        converted.push(await imageToDataUrl(blob));
      } catch {
        toast.error("That image couldn't be read. Try a PNG or JPG.");
      }
    }
    if (images.length > room) toast.info(`Only the first ${room} image${room === 1 ? "" : "s"} were added.`);
    setScreenshots((current) => [...current, ...converted].slice(0, REQUEST_MAX_SCREENSHOTS));
  }, [screenshots.length]);

  const capture = async () => {
    setCapturing(true);
    try {
      const shot = await captureScreenFrame();
      setScreenshots((current) => [...current, shot].slice(0, REQUEST_MAX_SCREENSHOTS));
    } catch (error) {
      // Cancelling the browser's screen picker is not an error.
      if (!(error instanceof DOMException && error.name === "NotAllowedError")) {
        toast.error("Couldn't capture the screen. Paste or add a screenshot instead.");
      }
    } finally {
      setCapturing(false);
      requestAnimationFrame(() => textArea.current?.focus());
    }
  };

  const onPaste = (event: ClipboardEvent) => {
    const files = Array.from(event.clipboardData.files);
    if (files.some((file) => file.type.startsWith("image/"))) {
      event.preventDefault();
      void addImages(files);
    }
  };

  const onDrop = (event: DragEvent) => {
    event.preventDefault();
    setDragging(false);
    void addImages(Array.from(event.dataTransfer.files));
  };

  const trimmed = message.trim();
  const canSend = trimmed.length >= 3 && !send.isPending;
  const sender = profile?.full_name || profile?.email || user?.email || "you";
  const outcome = sent ? describeSubmitOutcome(sent) : null;
  const full = screenshots.length >= REQUEST_MAX_SCREENSHOTS;

  return (
    <>
    <ScreenshotViewer images={screenshots} index={preview} onIndexChange={setPreview} title="Your screenshot" />
    <Dialog open={open && !capturing} onOpenChange={(next) => { if (!send.isPending) onOpenChange(next); }}>
      <DialogContent className="max-h-[92vh] grid-cols-1 overflow-y-auto sm:max-w-lg" onPaste={onPaste}>
        {outcome && sent ? (
          <div className="flex flex-col items-center gap-3 py-6 text-center" role="status">
            <div className="flex h-14 w-14 items-center justify-center rounded-full bg-emerald-500/10 text-emerald-600">
              <CheckCircle2 className="h-8 w-8" aria-hidden />
            </div>
            <DialogTitle className="text-lg">{outcome.title}</DialogTitle>
            <DialogDescription className="max-w-sm">
              {outcome.detail} You can follow its status here under "Your requests".
            </DialogDescription>
            <div className="mt-2 flex gap-2">
              <Button variant="outline" onClick={() => { reset(); requestAnimationFrame(() => textArea.current?.focus()); }}>
                Report another
              </Button>
              <Button onClick={() => onOpenChange(false)}>Done</Button>
            </div>
          </div>
        ) : (
          <form
            className="space-y-4"
            onSubmit={(event) => { event.preventDefault(); if (canSend) send.mutate(); }}
          >
            <DialogHeader>
              <DialogTitle>Report an issue or request a feature</DialogTitle>
              <DialogDescription>Goes straight to the Marshmallow team. You'll see the status here.</DialogDescription>
            </DialogHeader>

            <div role="radiogroup" aria-label="Type of request" className="grid grid-cols-2 gap-2">
              {KIND_OPTIONS.map((option) => {
                const selected = kind === option.value;
                return (
                  <button
                    key={option.value}
                    type="button"
                    role="radio"
                    aria-checked={selected}
                    onClick={() => setKind(option.value)}
                    className={cn(
                      "flex items-start gap-2.5 rounded-xl border p-3 text-left transition-all focus:outline-none focus-visible:ring-2 focus-visible:ring-ring/40",
                      selected
                        ? option.value === "issue"
                          ? "border-rose-500/40 bg-rose-500/5 ring-1 ring-rose-500/20"
                          : "border-primary/40 bg-primary/5 ring-1 ring-primary/20"
                        : "border-border/70 hover:bg-muted/50",
                    )}
                  >
                    <option.icon
                      className={cn("mt-0.5 h-4 w-4 shrink-0", selected ? (option.value === "issue" ? "text-rose-600" : "text-primary") : "text-muted-foreground")}
                      aria-hidden
                    />
                    <span className="min-w-0">
                      <span className="block text-sm font-semibold">{option.label}</span>
                      <span className="block text-xs text-muted-foreground">{option.hint}</span>
                    </span>
                  </button>
                );
              })}
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="support-request-message">{kind === "issue" ? "What's happening?" : "What do you need?"}</Label>
              <Textarea
                id="support-request-message"
                ref={textArea}
                autoFocus
                rows={5}
                maxLength={REQUEST_MAX_MESSAGE}
                value={message}
                placeholder={PLACEHOLDER[kind]}
                onChange={(event) => setMessage(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter" && (event.ctrlKey || event.metaKey) && canSend) {
                    event.preventDefault();
                    send.mutate();
                  }
                }}
                className="resize-none"
              />
              {message.length > REQUEST_MAX_MESSAGE - 500 && (
                <p className="text-right text-xs text-muted-foreground">{message.length}/{REQUEST_MAX_MESSAGE}</p>
              )}
            </div>

            <div
              onDragOver={(event) => { event.preventDefault(); setDragging(true); }}
              onDragLeave={() => setDragging(false)}
              onDrop={onDrop}
              className={cn(
                "rounded-xl border border-dashed p-3 transition-colors",
                dragging ? "border-primary bg-primary/5" : "border-border/80",
              )}
            >
              <div className="flex flex-wrap items-center gap-2">
                {screenshots.map((shot, index) => (
                  <div key={index} className="group relative h-16 w-24 overflow-hidden rounded-lg border border-border/70 bg-muted">
                    <button
                      type="button"
                      onClick={() => setPreview(index)}
                      className="block h-full w-full focus:outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
                      aria-label={`View screenshot ${index + 1}`}
                    >
                      <img src={shot} alt={`Screenshot ${index + 1}`} className="h-full w-full object-cover" />
                    </button>
                    <button
                      type="button"
                      onClick={() => setScreenshots((current) => current.filter((_, i) => i !== index))}
                      className="absolute right-1 top-1 rounded-full bg-background/90 p-0.5 shadow-sm"
                      aria-label={`Remove screenshot ${index + 1}`}
                    >
                      <X className="h-3 w-3" />
                    </button>
                  </div>
                ))}
                {!full && canCaptureScreen() && (
                  <Button type="button" variant="outline" size="sm" onClick={() => void capture()} className="gap-1.5">
                    <Camera className="h-3.5 w-3.5" /> Capture screen
                  </Button>
                )}
                {!full && (
                  <Button type="button" variant="ghost" size="sm" onClick={() => fileInput.current?.click()} className="gap-1.5">
                    <ImagePlus className="h-3.5 w-3.5" /> Add image
                  </Button>
                )}
                <input
                  ref={fileInput}
                  type="file"
                  accept="image/png,image/jpeg,image/webp"
                  multiple
                  hidden
                  aria-label="Add screenshot images"
                  onChange={(event) => { void addImages(Array.from(event.target.files ?? [])); event.target.value = ""; }}
                />
              </div>
              <p className="mt-2 text-xs text-muted-foreground">
                {full
                  ? `${REQUEST_MAX_SCREENSHOTS} screenshots attached (the maximum).`
                  : "Screenshots help us fix it faster. Paste (Ctrl+V), drop, or capture. Only Admin can see them."}
              </p>
            </div>

            {kind === "issue" && (
              <div className="flex items-center justify-between gap-3 rounded-xl bg-muted/40 px-3 py-2.5">
                <Label htmlFor="support-request-urgent" className="cursor-pointer text-sm font-normal">
                  <span className="font-semibold">Urgent</span> — it's stopping my work right now
                </Label>
                <Switch id="support-request-urgent" checked={urgent} onCheckedChange={setUrgent} />
              </div>
            )}

            <div className="flex flex-col-reverse gap-3 border-t border-border/60 pt-3 sm:flex-row sm:items-center sm:justify-between">
              <p className="text-xs text-muted-foreground" data-testid="support-request-sender">
                Sending as <span className="font-medium text-foreground">{sender}</span>
                {role ? ` · ${roleDisplayName(role)}` : ""}
                {pageTitle ? ` · from ${pageTitle}` : ""}
              </p>
              <Button type="submit" disabled={!canSend} className="gap-1.5">
                {send.isPending && <Loader2 className="h-4 w-4 animate-spin" />}
                {send.isPending ? "Sending…" : "Send"}
              </Button>
            </div>
          </form>
        )}

        {(myRequests.data?.length ?? 0) > 0 && (
          <div className="border-t border-border/60 pt-3">
            <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground">Your requests</p>
            <ul className="space-y-1.5">
              {myRequests.data!.map((item) => (
                <li key={item.id} className="text-sm">
                  <div className="flex items-center gap-2">
                    <span className="shrink-0 text-xs tabular-nums text-muted-foreground">#{item.ref}</span>
                    <span className="min-w-0 flex-1 truncate">{item.message}</span>
                    <span className="hidden shrink-0 text-xs text-muted-foreground sm:inline">
                      {formatDistanceToNow(new Date(item.created_at), { addSuffix: true })}
                    </span>
                    <span className={cn("shrink-0 rounded-full px-2 py-0.5 text-[11px] font-medium ring-1", STATUS_TONE[item.status])}>
                      {REQUEST_STATUS_LABEL[item.status]}
                    </span>
                  </div>
                  {item.review_note && (
                    <p className="ml-7 mt-0.5 line-clamp-2 text-xs text-muted-foreground">
                      <span className="font-semibold">{item.status === "rejected" ? "Reason: " : "Team: "}</span>
                      {item.review_note}
                    </p>
                  )}
                </li>
              ))}
            </ul>
          </div>
        )}
      </DialogContent>
    </Dialog>
    </>
  );
}
