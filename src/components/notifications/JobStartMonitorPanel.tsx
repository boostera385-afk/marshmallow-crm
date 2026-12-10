import { useState } from "react";
import { Link } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { useAuth } from "@/contexts/AuthContext";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { backgroundInterval } from "@/lib/overload-guard";
import { formatDateTime } from "@/lib/date-time-format";
import AiStatusBadge from "@/components/leads/AiStatusBadge";
import {
  acceptJobStartSuggestion, configureJobStartMonitor, jobStartAcceptTarget, fetchJobStartMonitor, jobStartSummary, retryJobStartCheck,
  saveJobStartApprovers, type JobStartMode, type JobStartRow, type JobStartStatus,
} from "@/lib/job-start-monitor";

const PAGE = 20;
const selectClass = "h-10 w-full rounded-md border bg-background px-3 text-sm";
const MODE_LABELS: Record<JobStartMode, string> = {
  off: "Off — no checks, no status changes",
  trial: "Trial — AI checks and suggests; it never moves a job by itself",
  on: "On — customer confirmed: AI moves the job; technician only: suggestion for a person; technician says completed: AI moves it to Payment Pending",
};

function Quote({ who, text }: { who: string; text: string }) {
  return <blockquote className="border-l-2 pl-2 text-sm"><span className="text-xs font-medium not-italic text-muted-foreground">{who}: </span><span className="italic">“{text}”</span></blockquote>;
}

const approverNames = (data: Pick<JobStartStatus, "approvers">) => data.approvers.map((person) => person.name).join(", ") || "no one";

function JobRow({ job, refresh, canApprove, approvers }: { job: JobStartRow; refresh: () => void; canApprove: boolean; approvers: string }) {
  const [busy, setBusy] = useState<"accept" | "retry" | null>(null);
  const r = job.result;
  const target = jobStartAcceptTarget(job);
  const canAccept = target !== null;
  const targetLabel = target === "payment_pending" ? "Payment Pending" : "Job in Progress";
  const run = async (action: "accept" | "retry") => {
    if (busy) return;
    setBusy(action);
    try {
      if (action === "accept" && target) { await acceptJobStartSuggestion(job.lead_id, job.generation, target); toast.success(`${job.job_id} moved to ${targetLabel}`); }
      else { await retryJobStartCheck(job.lead_id); toast.success("Check queued"); }
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not save. Retry.");
    } finally {
      // Refresh on success and on conflicts, so a stale suggestion is replaced.
      setBusy(null); refresh();
    }
  };
  return <article className="space-y-2 rounded-lg border p-4">
    <div className="flex flex-wrap justify-between gap-2">
      <h3 className="text-sm font-semibold"><Link className="text-primary hover:underline" to={`/leads/${job.lead_id}`}>{job.job_id}</Link>{job.customer_name ? ` · ${job.customer_name}` : ""}</h3>
      <span className="flex items-center gap-1.5 text-xs text-muted-foreground">{job.status.replace(/_/g, " ")}<AiStatusBadge lead={{ id: job.lead_id, status: job.status, status_source: job.status_source }} />{job.tech_name ? ` · Tech: ${job.tech_name}` : ""}</span>
    </div>
    <p className="text-sm">{jobStartSummary(job)}</p>
    {r && r.decision !== "unavailable" && <p className="text-xs text-muted-foreground">Score {r.score}%{r.reason ? ` · ${/^(Not counted|AI reported)/.test(r.reason) ? r.reason : `AI note: ${r.reason}`}` : ""}</p>}
    {r?.tech_quote && <Quote who="Technician" text={r.tech_quote} />}
    {r?.customer_quote && <Quote who="Customer" text={r.customer_quote} />}
    {r?.completed_quote && <Quote who="Technician (completed)" text={r.completed_quote} />}
    {r?.block_quote && <Quote who={r.block_side === "technician" ? "Technician (problem)" : "Customer (problem)"} text={r.block_quote} />}
    <p className="text-xs text-muted-foreground">Schedule: {job.scheduled_date ?? "not set"}{job.scheduled_time_start ? ` ${job.scheduled_time_start.slice(0, 5)}` : ""}{job.checked_at ? ` · Last AI check ${formatDateTime(job.checked_at)}` : ""}</p>
    <div className="flex flex-wrap gap-2">
      {canAccept && !canApprove && <p className="text-xs text-muted-foreground">Waiting for the AI approver ({approvers}) to move it to {targetLabel}.</p>}
      {canAccept && canApprove && <Button size="sm" disabled={busy !== null} onClick={() => { void run("accept"); }}>{busy === "accept" ? "Moving…" : `Move to ${targetLabel}`}</Button>}
      {(job.status === "scheduled" || job.status === "job_in_progress") && <Button size="sm" variant="outline" disabled={busy !== null} onClick={() => { void run("retry"); }}>{busy === "retry" ? "Queuing…" : "Check again"}</Button>}
    </div>
  </article>;
}

type ApproverOption = NonNullable<JobStartStatus["approver_options"]>[number];

/** Admin only: who gets the AI pop-ups and may accept them. None ticked = every Admin. */
function ApproverEditor({ options, onSaved }: { options: ApproverOption[]; onSaved: () => void }) {
  const [chosen, setChosen] = useState<string[] | null>(null);
  const [reason, setReason] = useState("");
  const [saving, setSaving] = useState(false);
  const selected = chosen ?? options.filter((option) => option.selected).map((option) => option.id);
  const toggle = (id: string) => setChosen(selected.includes(id) ? selected.filter((value) => value !== id) : [...selected, id]);
  const save = async () => {
    if (saving || !chosen) return;
    setSaving(true);
    try {
      await saveJobStartApprovers({ approverIds: chosen, reason });
      setChosen(null); setReason(""); onSaved(); toast.success("AI approvers saved");
    } catch (error) { toast.error(error instanceof Error ? error.message : "Could not save the AI approvers"); }
    finally { setSaving(false); }
  };
  return <fieldset className="space-y-2 rounded-lg border p-3">
    <legend className="px-1 text-sm font-medium">AI approvers</legend>
    <p className="text-xs text-muted-foreground">Only the people ticked get the AI pop-ups (Job in Progress, Payment Pending) and can accept them. Tick no one for every Admin.</p>
    <div className="grid gap-1 sm:grid-cols-2">
      {options.map((option) => <label key={option.id} className="flex items-center gap-2 text-sm">
        <input type="checkbox" className="h-4 w-4" checked={selected.includes(option.id)} onChange={() => toggle(option.id)} />
        {option.name} <span className="text-xs text-muted-foreground">{option.role === "admin" ? "Admin" : "Processor"}</span>
      </label>)}
    </div>
    <Label htmlFor="job-start-approvers-reason">Reason for the approver change</Label>
    <Textarea id="job-start-approvers-reason" value={reason} maxLength={2000} onChange={(event) => setReason(event.target.value)} />
    <div className="flex gap-2">
      <Button disabled={saving || !chosen || reason.trim().length < 10} onClick={() => { void save(); }}>{saving ? "Saving…" : "Save approvers"}</Button>
      {chosen && <Button variant="ghost" disabled={saving} onClick={() => { setChosen(null); setReason(""); }}>Discard</Button>}
    </div>
  </fieldset>;
}

/** Admin and Processor only: technician chats are hidden from CS Admin and CS. */
export default function JobStartMonitorPanel() {
  const { user, role } = useAuth();
  const client = useQueryClient();
  const allowed = role === "admin" || role === "processor";
  const [open, setOpen] = useState(false);
  const [offset, setOffset] = useState(0);
  const [mode, setMode] = useState<JobStartMode | null>(null);
  const [draftRevision, setDraftRevision] = useState<string | null>(null);
  const [reason, setReason] = useState("");
  const [saving, setSaving] = useState(false);
  const query = useQuery({
    queryKey: ["job-start-monitor", user?.id, role, offset], queryFn: () => fetchJobStartMonitor(offset),
    enabled: allowed && open, refetchInterval: open ? backgroundInterval(30000) : false,
  });
  if (!allowed) return null;
  const refresh = () => {
    void client.invalidateQueries({ queryKey: ["job-start-monitor"] });
    void client.invalidateQueries({ queryKey: ["leads"] });
    void client.invalidateQueries({ queryKey: ["lead"] });
  };
  const save = async () => {
    if (!query.data || saving || !mode) return;
    setSaving(true);
    try {
      await configureJobStartMonitor({ mode, reason, expectedChangedAt: draftRevision ?? query.data.changed_at });
      setMode(null); setDraftRevision(null); setReason(""); refresh(); toast.success("AI Job in Progress setting saved");
    } catch (error) { toast.error(error instanceof Error ? error.message : "Could not save the setting"); }
    finally { setSaving(false); }
  };
  const data = query.data;
  return <details className="rounded-xl border bg-card p-4" onToggle={(event) => setOpen(event.currentTarget.open)}>
    <summary className="cursor-pointer font-semibold">AI Job in Progress</summary>
    <div className="mt-4 space-y-4">
      <p className="text-sm text-muted-foreground">For <strong>Scheduled</strong> and <strong>Job in Progress</strong> jobs once the appointment time has passed. AI reads the technician's chat and the customer's chat in Quo (texts and calls). When the <strong>customer</strong> confirms the technician contacted them (called, came, is working), the job moves to <strong>Job in Progress</strong> with an <strong>AI</strong> marker. When only the technician confirms (60%), the <strong>AI approvers</strong> get an <strong>AI suggestion</strong> pop-up to check and move it (it is also listed here). When the <strong>technician</strong> says the job is <strong>completed</strong>, the job moves to <strong>Payment Pending</strong> with an <strong>AI</strong> marker (Job in Progress jobs are checked for this for 14 days). A problem from either side (no answer, no-show, cancel, reschedule) changes nothing. The agreed schedule never changes.</p>
      {query.isError ? <p role="alert" className="text-sm text-destructive">{query.error.message} <Button variant="outline" size="sm" onClick={refresh}>Retry</Button></p>
        : !data ? <p role="status">Loading…</p> : <>
          <p className="text-sm">Setting: <strong>{MODE_LABELS[data.mode]}</strong> · {data.daily_checks}/{data.daily_limit} AI checks today</p>
          <p className="text-sm">AI approvals: <strong>{approverNames(data)}</strong>{data.approvers_default ? " (all Admins)" : ""}. Only they get the AI pop-ups and can move a job from an AI suggestion. Anyone allowed can still change a status by hand.</p>
          {data.ingestion_paused && <p role="status" className="text-sm text-destructive">Quo ingestion is paused. No checks or status changes run.</p>}
          {data.cooldown_until && Date.parse(data.cooldown_until) > Date.now() && <p role="status" className="text-sm">AI provider cooldown until {formatDateTime(data.cooldown_until)}.</p>}
          {data.can_configure && <div className="space-y-2 rounded-lg border p-3">
            {draftRevision && draftRevision !== data.changed_at && <p role="alert" className="text-sm text-destructive">Another Admin changed this setting. Discard your draft to see it. Off always works.</p>}
            <Label htmlFor="job-start-mode">Mode</Label>
            <select id="job-start-mode" className={selectClass} value={mode ?? data.mode} onChange={(event) => { setDraftRevision((previous) => previous ?? data.changed_at); setMode(event.target.value as JobStartMode); }}>
              {(Object.keys(MODE_LABELS) as JobStartMode[]).map((key) => <option key={key} value={key}>{MODE_LABELS[key]}</option>)}
            </select>
            <Label htmlFor="job-start-reason">Reason for the change</Label>
            <Textarea id="job-start-reason" value={reason} maxLength={2000} onChange={(event) => setReason(event.target.value)} />
            <div className="flex gap-2">
              <Button disabled={saving || reason.trim().length < 10 || !mode} onClick={() => { void save(); }}>{saving ? "Saving…" : "Save setting"}</Button>
              {draftRevision && <Button variant="ghost" disabled={saving} onClick={() => { setMode(null); setDraftRevision(null); setReason(""); }}>Discard draft</Button>}
            </div>
          </div>}
          {data.can_configure && data.approver_options && <ApproverEditor options={data.approver_options} onSaved={refresh} />}
          <div className="grid gap-3 lg:grid-cols-2">{data.rows.map((job) => <JobRow key={job.lead_id} job={job} refresh={refresh} canApprove={data.can_approve} approvers={approverNames(data)} />)}</div>
          {!data.rows.length && <p role="status" className="text-sm text-muted-foreground">No job has been checked yet.</p>}
          <nav aria-label="AI Job in Progress pages" className="flex items-center justify-center gap-3">
            <Button variant="outline" disabled={!offset} onClick={() => setOffset(Math.max(0, offset - PAGE))}>Previous</Button>
            <span className="text-xs">{data.total} checked jobs · Page {Math.floor(offset / PAGE) + 1}</span>
            <Button variant="outline" disabled={offset + PAGE >= data.total} onClick={() => setOffset(offset + PAGE)}>Next</Button>
          </nav>
        </>}
    </div>
  </details>;
}
