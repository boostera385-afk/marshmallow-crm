import { useEffect, useMemo, useState } from "react";
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { formatDistanceToNow } from "date-fns";
import { AlertTriangle, Bug, Check, CheckCheck, Hammer, Loader2, RotateCcw, Send, Sparkles, Trash2, X } from "lucide-react";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import {
  AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { cn } from "@/lib/utils";
import { STATUS_TONE } from "@/components/support/status-tone";
import ScreenshotViewer from "@/components/support/ScreenshotViewer";
import ReviewDecisionDialog, { type ReviewDecision } from "@/components/support/ReviewDecisionDialog";
import {
  REQUEST_BUCKET,
  REQUEST_COLUMNS,
  REQUEST_QUERY_KEY,
  REQUEST_RETENTION_DAYS,
  REQUEST_STATUS_LABEL,
  deleteSupportRequests,
  isRequestClosed,
  resendSupportRequestToSlack,
  roleDisplayName,
  setSupportRequestStatus,
  statusesForView,
  type RequestKind,
  type RequestStatus,
  type SupportRequestRow,
  type RequestView,
} from "@/lib/support-requests";

type KindFilter = "all" | RequestKind;

const PAGE_SIZE = 100;
const countLabel = (count: number) => `${count} request${count === 1 ? "" : "s"}`;

const VIEW_FILTERS: { key: RequestView; label: string }[] = [
  { key: "open", label: "Open" },
  { key: "done", label: "Done" },
  { key: "rejected", label: "Rejected" },
  { key: "all", label: "All" },
];

/** The next steps offered for each status. */
const ACTIONS: Record<RequestStatus, { status: RequestStatus; label: string; icon: typeof Check; primary?: boolean }[]> = {
  new: [
    { status: "approved", label: "Approve", icon: Check, primary: true },
    { status: "rejected", label: "Reject", icon: X },
  ],
  approved: [
    { status: "in_progress", label: "Start work", icon: Hammer, primary: true },
    { status: "done", label: "Mark done", icon: CheckCheck },
    { status: "rejected", label: "Reject", icon: X },
  ],
  in_progress: [
    { status: "done", label: "Mark done", icon: CheckCheck, primary: true },
    { status: "rejected", label: "Reject", icon: X },
  ],
  done: [{ status: "approved", label: "Reopen", icon: RotateCcw }],
  rejected: [{ status: "new", label: "Reopen", icon: RotateCcw }],
};


export default function IssuesRequestsTab({ highlightId }: { highlightId?: string | null }) {
  const queryClient = useQueryClient();
  const [view, setView] = useState<RequestView>("open");
  const [kind, setKind] = useState<KindFilter>("all");
  const [viewer, setViewer] = useState<{ rowId: string; index: number } | null>(null);
  const [decision, setDecision] = useState<ReviewDecision | null>(null);
  const [limit, setLimit] = useState(PAGE_SIZE);
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [deleting, setDeleting] = useState<SupportRequestRow[] | null>(null);

  const showList = (next: { view?: RequestView; kind?: KindFilter }) => {
    if (next.view) setView(next.view);
    if (next.kind) setKind(next.kind);
    setLimit(PAGE_SIZE);
    setSelected(new Set());
  };

  const requests = useQuery({
    queryKey: [...REQUEST_QUERY_KEY, "admin", view, kind, limit],
    // "Load more" keeps the list on screen; another tab or filter never shows the previous one.
    placeholderData: (previous, query) => (query?.queryKey[2] === view && query?.queryKey[3] === kind ? keepPreviousData(previous) : undefined),
    queryFn: async () => {
      let query = supabase
        .from("support_requests" as never)
        .select(REQUEST_COLUMNS)
        .order("created_at", { ascending: false })
        .limit(limit + 1); // one extra tells whether there are more
      const statuses = statusesForView(view);
      if (statuses) query = query.in("status", statuses);
      if (kind !== "all") query = query.eq("kind", kind);
      const { data, error } = await query;
      if (error) throw error;
      return (data ?? []) as unknown as SupportRequestRow[];
    },
  });

  const rows = useMemo(() => (requests.data ?? []).slice(0, limit), [requests.data, limit]);
  const hasMore = (requests.data?.length ?? 0) > limit;
  const closedRows = useMemo(() => rows.filter((row) => isRequestClosed(row.status)), [rows]);
  // Only what is on screen and still closed counts as selected.
  const selectedRows = closedRows.filter((row) => selected.has(row.id));
  const paths = useMemo(() => rows.flatMap((row) => row.screenshot_paths ?? []), [rows]);

  // One batched signing call for every screenshot on screen.
  const signed = useQuery({
    queryKey: [...REQUEST_QUERY_KEY, "screenshots", paths],
    enabled: paths.length > 0,
    staleTime: 50 * 60_000,
    queryFn: async () => {
      const { data, error } = await supabase.storage.from(REQUEST_BUCKET).createSignedUrls(paths, 3600);
      if (error) throw error;
      return new Map((data ?? []).filter((item) => item.signedUrl).map((item) => [item.path, item.signedUrl]));
    },
  });

  const viewerRow = viewer ? rows.find((row) => row.id === viewer.rowId) : undefined;
  const viewerImages = (viewerRow?.screenshot_paths ?? [])
    .map((path) => signed.data?.get(path))
    .filter((url): url is string => Boolean(url));

  useEffect(() => {
    if (!highlightId || !rows.some((row) => row.id === highlightId)) return;
    document.getElementById(`support-request-${highlightId}`)?.scrollIntoView({ behavior: "smooth", block: "center" });
  }, [highlightId, rows]);

  const statusChange = useMutation({
    mutationFn: ({ id, status, note }: { id: string; status: RequestStatus; note: string }) => setSupportRequestStatus(id, status, note),
    onSuccess: (result, variables) => {
      setDecision(null);
      toast.success(`Marked ${REQUEST_STATUS_LABEL[variables.status]}`, {
        description: result.slack === "failed" ? "Saved. The Slack update couldn't be posted." : undefined,
      });
      void queryClient.invalidateQueries({ queryKey: REQUEST_QUERY_KEY });
    },
    onError: (error) => toast.error("Status not changed", { description: error instanceof Error ? error.message : undefined }),
  });

  const resend = useMutation({
    mutationFn: (id: string) => resendSupportRequestToSlack(id),
    onSuccess: (result) => {
      if (result.slack === "sent") toast.success("Posted to Slack");
      else if (result.slack === "not_configured") toast.error("Slack isn't connected yet", { description: "Ask the developer to set the Slack webhook secret." });
      else toast.error("Slack is still not accepting the alert. Try again later.");
      void queryClient.invalidateQueries({ queryKey: REQUEST_QUERY_KEY });
    },
    onError: (error) => toast.error("Couldn't resend", { description: error instanceof Error ? error.message : undefined }),
  });

  const remove = useMutation({
    mutationFn: (targets: SupportRequestRow[]) => deleteSupportRequests(targets.map((row) => row.id)),
    onSuccess: (result) => {
      const notes = [
        result.skipped > 0 ? `${countLabel(result.skipped)} skipped: reopened or already deleted.` : "",
        result.logged ? "" : "The activity log entry couldn't be saved.",
      ].filter(Boolean).join(" ");
      if (result.error) toast.error(`Deleted ${countLabel(result.refs.length)}, then stopped`, { description: result.error });
      else if (result.refs.length) toast.success(`Deleted ${countLabel(result.refs.length)}`, { description: notes || undefined });
      else toast.info("Nothing was deleted", { description: notes || undefined });
      setSelected(new Set());
    },
    onError: (error) => toast.error("Requests not deleted", { description: error instanceof Error ? error.message : undefined }),
    onSettled: () => {
      setDeleting(null);
      void queryClient.invalidateQueries({ queryKey: REQUEST_QUERY_KEY });
    },
  });

  const toggle = (id: string, on: boolean) => setSelected((current) => {
    const next = new Set(current);
    if (on) next.add(id); else next.delete(id);
    return next;
  });

  const busyId = statusChange.isPending ? statusChange.variables?.id : resend.isPending ? resend.variables : null;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-base font-semibold tracking-[-0.02em]">Issues &amp; Requests</h2>
          <p className="text-sm text-muted-foreground">
            Sent by your team from the CRM and Donut. Done requests are kept until an Admin deletes them. Rejected requests are deleted automatically after {REQUEST_RETENTION_DAYS} days.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <div className="flex rounded-xl bg-muted/50 p-1" role="tablist" aria-label="Request status">
            {VIEW_FILTERS.map((filter) => (
              <button
                key={filter.key}
                type="button"
                role="tab"
                aria-selected={view === filter.key}
                onClick={() => showList({ view: filter.key })}
                className={cn(
                  "rounded-lg px-3 py-1.5 text-xs font-semibold transition-colors",
                  view === filter.key ? "bg-card text-foreground shadow-sm" : "text-muted-foreground hover:text-foreground",
                )}
              >
                {filter.label}
              </button>
            ))}
          </div>
          <div className="flex rounded-xl bg-muted/50 p-1" role="tablist" aria-label="Request type">
            {([["all", "All types"], ["issue", "Issues"], ["feature", "Features"]] as const).map(([key, label]) => (
              <button
                key={key}
                type="button"
                role="tab"
                aria-selected={kind === key}
                onClick={() => showList({ kind: key })}
                className={cn(
                  "rounded-lg px-3 py-1.5 text-xs font-semibold transition-colors",
                  kind === key ? "bg-card text-foreground shadow-sm" : "text-muted-foreground hover:text-foreground",
                )}
              >
                {label}
              </button>
            ))}
          </div>
        </div>
      </div>

      {requests.isPending && (
        <div className="flex items-center gap-2 p-6 text-sm text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" /> Loading requests…</div>
      )}
      {requests.isError && (
        <div className="rounded-xl border border-destructive/30 bg-destructive/5 p-4 text-sm text-destructive">
          Requests couldn't be loaded. {requests.error instanceof Error ? requests.error.message : ""}
        </div>
      )}
      {requests.isSuccess && rows.length === 0 && (
        <div className="rounded-2xl border border-dashed border-border/80 p-10 text-center text-sm text-muted-foreground">
          Nothing here. New issues and requests from the team will appear in this list.
        </div>
      )}

      {closedRows.length > 0 && (
        <div className="flex min-h-10 flex-wrap items-center justify-between gap-3 rounded-xl border border-border/60 bg-muted/30 px-4 py-2">
          <label className="flex cursor-pointer items-center gap-2 text-sm">
            <Checkbox
              checked={selectedRows.length === closedRows.length ? true : selectedRows.length > 0 ? "indeterminate" : false}
              onCheckedChange={(on) => setSelected(on === true ? new Set(closedRows.map((row) => row.id)) : new Set())}
              disabled={remove.isPending}
            />
            {view === "all" ? `Select all closed (${closedRows.length})` : `Select all (${closedRows.length})`}
          </label>
          {selectedRows.length > 0 && (
            <Button size="sm" variant="destructive" disabled={remove.isPending} onClick={() => setDeleting(selectedRows)} className="h-8 gap-1.5">
              <Trash2 className="h-3.5 w-3.5" /> Delete selected ({selectedRows.length})
            </Button>
          )}
        </div>
      )}

      <AlertDialog open={deleting !== null} onOpenChange={(open) => { if (!open && !remove.isPending) setDeleting(null); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {deleting?.length === 1 ? `Delete request #${deleting[0].ref}?` : `Delete ${countLabel(deleting?.length ?? 0)}?`}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {deleting?.length === 1 ? "The request and its screenshots" : "These requests and their screenshots"} will be deleted for everyone,
              including the sender. This can't be undone.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={remove.isPending}>Cancel</AlertDialogCancel>
            <Button variant="destructive" disabled={remove.isPending} onClick={() => deleting && remove.mutate(deleting)} className="gap-1.5">
              {remove.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : <Trash2 className="h-4 w-4" />} Delete
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <ReviewDecisionDialog
        decision={decision}
        pending={statusChange.isPending}
        onCancel={() => setDecision(null)}
        onConfirm={(note) => decision && statusChange.mutate({ id: decision.requestId, status: decision.status, note })}
      />

      <ScreenshotViewer
        images={viewerImages}
        index={viewer && viewerImages.length ? Math.min(viewer.index, viewerImages.length - 1) : null}
        onIndexChange={(index) => setViewer(index === null || !viewer ? null : { ...viewer, index })}
        title={viewerRow ? `${viewerRow.kind === "issue" ? "Issue" : "Feature"} #${viewerRow.ref}` : "Screenshot"}
      />

      <ul className="space-y-3">
        {rows.map((row) => {
          const KindIcon = row.kind === "issue" ? Bug : Sparkles;
          const busy = busyId === row.id;
          return (
            <li
              key={row.id}
              id={`support-request-${row.id}`}
              className={cn(
                "rounded-2xl border bg-card p-4 shadow-premium-sm transition-shadow",
                row.id === highlightId ? "border-primary/50 ring-2 ring-primary/20" : "border-border/60",
              )}
            >
              <div className="flex flex-wrap items-center gap-2 text-xs">
                {isRequestClosed(row.status) && (
                  <Checkbox
                    checked={selected.has(row.id)}
                    onCheckedChange={(on) => toggle(row.id, on === true)}
                    disabled={remove.isPending}
                    aria-label={`Select request #${row.ref}`}
                  />
                )}
                <span className={cn(
                  "inline-flex items-center gap-1 rounded-full px-2 py-0.5 font-semibold",
                  row.kind === "issue" ? "bg-rose-500/10 text-rose-700 dark:text-rose-300" : "bg-primary/10 text-primary",
                )}>
                  <KindIcon className="h-3 w-3" aria-hidden /> {row.kind === "issue" ? "Issue" : "Feature"} #{row.ref}
                </span>
                {row.is_urgent && (
                  <span className="inline-flex items-center gap-1 rounded-full bg-destructive/10 px-2 py-0.5 font-semibold text-destructive">
                    <AlertTriangle className="h-3 w-3" aria-hidden /> Urgent
                  </span>
                )}
                <span className={cn("rounded-full px-2 py-0.5 font-medium ring-1", STATUS_TONE[row.status])}>{REQUEST_STATUS_LABEL[row.status]}</span>
                <span className="ml-auto text-muted-foreground" title={new Date(row.created_at).toLocaleString()}>
                  {formatDistanceToNow(new Date(row.created_at), { addSuffix: true })}
                </span>
              </div>

              <p className="mt-2 whitespace-pre-wrap break-words text-sm leading-relaxed">{row.message}</p>

              {row.review_note && (
                <div className={cn(
                  "mt-3 rounded-xl border-l-4 px-3 py-2 text-sm",
                  row.status === "rejected" ? "border-destructive/50 bg-destructive/5" : "border-primary/40 bg-primary/5",
                )}>
                  <p className="text-xs font-semibold text-muted-foreground">
                    {row.status === "rejected" ? "Reason" : "Comment"}{row.reviewed_by_name ? ` · ${row.reviewed_by_name}` : ""}
                  </p>
                  <p className="mt-0.5 whitespace-pre-wrap break-words">{row.review_note}</p>
                </div>
              )}

              {row.screenshot_paths.length > 0 && (
                <div className="mt-3 flex flex-wrap gap-2">
                  {row.screenshot_paths.map((path, index) => {
                    const url = signed.data?.get(path);
                    return url ? (
                      <button
                        key={path}
                        type="button"
                        onClick={() => setViewer({ rowId: row.id, index })}
                        className="block h-20 w-32 overflow-hidden rounded-lg border border-border/70 bg-muted transition hover:opacity-90 hover:ring-2 hover:ring-primary/30 focus:outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
                        aria-label={`View screenshot ${index + 1} for request #${row.ref}`}
                      >
                        <img src={url} alt={`Screenshot ${index + 1} for request #${row.ref}`} className="h-full w-full object-cover" loading="lazy" />
                      </button>
                    ) : (
                      <div key={path} className="flex h-20 w-32 items-center justify-center rounded-lg border border-border/70 bg-muted text-[11px] text-muted-foreground">
                        {signed.isPending ? "Loading…" : "Unavailable"}
                      </div>
                    );
                  })}
                </div>
              )}

              <div className="mt-3 flex flex-wrap items-center justify-between gap-3 border-t border-border/50 pt-3">
                <p className="text-xs text-muted-foreground">
                  <span className="font-medium text-foreground">{row.reporter_name || row.reporter_email || "Unknown user"}</span>
                  {row.reporter_role ? ` · ${roleDisplayName(row.reporter_role)}` : ""}
                  {" · "}{row.source === "donut" ? "Donut" : row.page_title ? `CRM · ${row.page_title}` : "CRM"}
                  {row.reviewed_by_name && row.status !== "new" ? ` · ${REQUEST_STATUS_LABEL[row.status]} by ${row.reviewed_by_name}` : ""}
                </p>
                <div className="flex flex-wrap items-center gap-2">
                  {(row.slack_status === "failed" || row.slack_status === "not_configured") && (
                    <Button size="sm" variant="ghost" disabled={busy} onClick={() => resend.mutate(row.id)} className="h-8 gap-1.5 text-amber-700 dark:text-amber-300">
                      <Send className="h-3.5 w-3.5" /> {row.slack_status === "failed" ? "Slack alert failed · Resend" : "Not on Slack · Send"}
                    </Button>
                  )}
                  {ACTIONS[row.status].map((action) => (
                    <Button
                      key={action.status}
                      size="sm"
                      variant={action.primary ? "default" : "outline"}
                      disabled={busy}
                      onClick={() => setDecision({
                        requestId: row.id,
                        ref: row.ref,
                        summary: row.message,
                        status: action.status,
                        actionLabel: action.label,
                      })}
                      className="h-8 gap-1.5"
                    >
                      {busy && statusChange.variables?.status === action.status
                        ? <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        : <action.icon className="h-3.5 w-3.5" />}
                      {action.label}
                    </Button>
                  ))}
                  {isRequestClosed(row.status) && (
                    <Button
                      size="sm" variant="ghost" disabled={busy || remove.isPending} onClick={() => setDeleting([row])}
                      aria-label={`Delete request #${row.ref}`} className="h-8 gap-1.5 text-destructive hover:bg-destructive/10 hover:text-destructive"
                    >
                      <Trash2 className="h-3.5 w-3.5" /> Delete
                    </Button>
                  )}
                </div>
              </div>
            </li>
          );
        })}
      </ul>

      {hasMore && (
        <div className="flex justify-center">
          <Button variant="outline" size="sm" disabled={requests.isFetching} onClick={() => setLimit((current) => current + PAGE_SIZE)} className="gap-1.5">
            {requests.isFetching && <Loader2 className="h-3.5 w-3.5 animate-spin" />} Load more
          </Button>
        </div>
      )}
    </div>
  );
}
