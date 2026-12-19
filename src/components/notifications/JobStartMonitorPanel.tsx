import { useState } from "react";
import { Link } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { useAuth } from "@/contexts/AuthContext";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { backgroundInterval } from "@/lib/overload-guard";
import { formatDateTime } from "@/lib/date-time-format";
import AiStatusBadge from "@/components/leads/AiStatusBadge";
import {
  acceptJobStartSuggestion, canRejectJobStart, configureJobStartMonitor, fetchJobStartScorecard, jobStartAcceptTarget, fetchJobStartMonitor,
  JOB_START_TARGET_LABELS, jobStartSummary, rejectJobStartResult, retryJobStartCheck, saveJobStartApprovers, type JobStartMode, type JobStartRow, type JobStartStatus,
} from "@/lib/job-start-monitor";

const PAGE = 20;
const selectClass = "h-10 w-full rounded-md border bg-background px-3 text-sm";
const MODE_LABELS: Record<JobStartMode, string> = {
  off: "Off — no checks, no status changes",
  trial: "Trial — AI checks and suggests; it never moves a job by itself",
  on: "On — the automatic moves ticked below happen by themselves; everything else waits for an AI approver",
};
const DECISION_LABELS: Record<string, string> = {
  completed: "Technician said completed", started: "Work started", conversation: "Both sides talked",
  confirmed: "Customer confirmed (old rule)", suggested: "One side only (suggestion)",
  blocked: "Problem reported", not_yet: "Nothing yet", needs_review: "Check the chats", unavailable: "AI unavailable",
};
const GATE_LABELS: Record<string, string> = {
  payment_pending: "Automatic Payment Pending", job_in_progress: "Automatic Job in Progress (work started)",
  tech_conversate_cx: "Automatic Tech Conversate Cx (both sides talked)",
};
const statusLabel = (status: string | null) => status ? status.replace(/_/g, " ") : "no change yet";

function Quote({ who, text }: { who: string; text: string }) {
  return <blockquote className="border-l-2 pl-2 text-sm"><span className="text-xs font-medium not-italic text-muted-foreground">{who}: </span><span className="italic">“{text}”</span></blockquote>;
}

const approverNames = (data: Pick<JobStartStatus, "approvers">) => data.approvers.map((person) => person.name).join(", ") || "no one";

function JobRow({ job, refresh, canApprove, approvers }: { job: JobStartRow; refresh: () => void; canApprove: boolean; approvers: string }) {
  const [busy, setBusy] = useState<"accept" | "retry" | "reject" | null>(null);
  const [rejecting, setRejecting] = useState(false);
  const [note, setNote] = useState("");
  const r = job.result;
  const target = jobStartAcceptTarget(job);
  const canAccept = target !== null;
  const canReject = canApprove && canRejectJobStart(job);
  const targetLabel = target ? JOB_START_TARGET_LABELS[target] : "";
  const run = async (action: "accept" | "retry" | "reject") => {
    if (busy) return;
    setBusy(action);
    try {
      if (action === "accept" && target) { await acceptJobStartSuggestion(job.lead_id, job.generation, target); toast.success(`${job.job_id} moved to ${targetLabel}`); }
      else if (action === "reject") {
        await rejectJobStartResult(job.lead_id, { generation: job.generation, note });
        setRejecting(false); setNote(""); toast.success(`AI result for ${job.job_id} marked wrong. Fix the status by hand if needed.`);
      }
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
    {r && r.decision !== "unavailable" && <p className="text-xs text-muted-foreground">Score {r.score}%{r.reason ? ` · ${r.reason}` : ""}</p>}
    {/* The AI's own sentence can claim more than the rules counted: shown apart, never as the result. */}
    {r?.ai_note && r.ai_note !== r.reason && <p className="text-xs italic text-muted-foreground">AI's own note (not the result): {r.ai_note}</p>}
    {r?.tech_quote && <Quote who="Technician" text={r.tech_quote} />}
    {r?.customer_quote && <Quote who="Customer" text={r.customer_quote} />}
    {r?.started_quote && <Quote who={r.started_side === "technician" ? "Technician (work started)" : "Customer (work started)"} text={r.started_quote} />}
    {r?.completed_quote && <Quote who="Technician (completed)" text={r.completed_quote} />}
    {r?.block_quote && <Quote who={r.block_side === "technician" ? "Technician (problem)" : "Customer (problem)"} text={r.block_quote} />}
    <p className="text-xs text-muted-foreground">Schedule: {job.scheduled_date ?? "not set"}{job.scheduled_time_start ? ` ${job.scheduled_time_start.slice(0, 5)}` : ""}{job.checked_at ? ` · Last AI check ${formatDateTime(job.checked_at)}` : ""}</p>
    <div className="flex flex-wrap gap-2">
      {canAccept && !canApprove && <p className="text-xs text-muted-foreground">Waiting for the AI approver ({approvers}) to move it to {targetLabel}.</p>}
      {canAccept && canApprove && <Button size="sm" disabled={busy !== null} onClick={() => { void run("accept"); }}>{busy === "accept" ? "Moving…" : `Move to ${targetLabel}`}</Button>}
      {["scheduled", "tech_conversate_cx", "job_in_progress"].includes(job.status) && <Button size="sm" variant="outline" disabled={busy !== null} onClick={() => { void run("retry"); }}>{busy === "retry" ? "Queuing…" : "Check again"}</Button>}
      {canReject && !rejecting && <Button size="sm" variant="ghost" disabled={busy !== null} onClick={() => setRejecting(true)}>AI is wrong</Button>}
    </div>
    {rejecting && <div className="space-y-2 rounded-md border p-2">
      <Label htmlFor={`job-start-reject-${job.lead_id}`}>What was wrong? (optional)</Label>
      <Textarea id={`job-start-reject-${job.lead_id}`} value={note} maxLength={500} onChange={(event) => setNote(event.target.value)} />
      <p className="text-xs text-muted-foreground">This only marks the AI result wrong for the accuracy score. It does not change the job's status.</p>
      <div className="flex gap-2">
        <Button size="sm" variant="destructive" disabled={busy !== null} onClick={() => { void run("reject"); }}>{busy === "reject" ? "Saving…" : "Mark AI result wrong"}</Button>
        <Button size="sm" variant="ghost" disabled={busy !== null} onClick={() => { setRejecting(false); setNote(""); }}>Cancel</Button>
      </div>
    </div>}
  </article>;
}

/** Admin only: how right the AI was, from every check and what the office did next (20261231002800). */
function Scorecard() {
  const { user, role } = useAuth();
  const [open, setOpen] = useState(false);
  const days = 14;
  const query = useQuery({
    queryKey: ["job-start-scorecard", user?.id, role, days], queryFn: () => fetchJobStartScorecard(days),
    enabled: open, staleTime: 60_000,
  });
  const data = query.data;
  return <details className="rounded-lg border p-3" onToggle={(event) => setOpen(event.currentTarget.open)}>
    <summary className="cursor-pointer text-sm font-medium">AI accuracy (last {days} days)</summary>
    <div className="mt-3 space-y-3">
      <p className="text-xs text-muted-foreground">Each check is judged by what happened next: the AI approver's Accept or "AI is wrong", otherwise the job's next status change by a person. "Missed" means the office moved the job and the AI had not called it.</p>
      {query.isError ? <p role="alert" className="text-sm text-destructive">{query.error.message} <Button variant="outline" size="sm" onClick={() => { void query.refetch(); }}>Retry</Button></p>
        : !data ? <p role="status">Loading…</p> : <>
          <p className="text-sm">{data.checks} checks · {data.unavailable} AI unavailable · {data.shared_quotes} technician messages refused for being about two jobs</p>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <caption className="sr-only">AI results by decision</caption>
              <thead><tr className="text-xs text-muted-foreground"><th scope="col" className="py-1 pr-3">Decision</th><th scope="col" className="pr-3">Total</th><th scope="col" className="pr-3">Right</th><th scope="col" className="pr-3">Wrong</th><th scope="col" className="pr-3">Missed</th><th scope="col">Waiting</th></tr></thead>
              <tbody>{data.by_decision.map((row) => <tr key={row.decision} className="border-t">
                <th scope="row" className="py-1 pr-3 font-normal">{DECISION_LABELS[row.decision] ?? row.decision}</th>
                <td className="pr-3">{row.total}</td><td className="pr-3">{row.right_n}</td><td className="pr-3">{row.wrong}</td><td className="pr-3">{row.missed}</td><td>{row.open}</td>
              </tr>)}</tbody>
            </table>
          </div>
          <ul className="space-y-1 text-sm">
            {data.gates.map((gate) => <li key={gate.rule}>
              <strong>{GATE_LABELS[gate.rule]}:</strong>{" "}
              <span className={gate.ready ? "text-emerald-700 dark:text-emerald-400" : "text-muted-foreground"}>{gate.ready ? "ready to turn on (your decision)" : "not ready"}</span>
              {` · ${gate.judged} judged, ${gate.wrong} wrong`}{gate.recall != null ? ` · caught ${Math.round(gate.recall * 100)}% of the office's moves` : ""}
              <span className="block text-xs text-muted-foreground">Needs: {gate.needs}</span>
            </li>)}
            <li className="text-xs text-muted-foreground">Contact confirmed by only one side always stays a suggestion for a person.</li>
          </ul>
          {data.review.length > 0 && <div className="space-y-1">
            <p className="text-sm font-medium">Latest wrong and missed</p>
            <ul className="space-y-1 text-sm">{data.review.map((item) => <li key={`${item.lead_id}-${item.checked_at}`}>
              <Link className="text-primary hover:underline" to={`/leads/${item.lead_id}`}>{item.job_id ?? "Job"}</Link>
              {` · ${DECISION_LABELS[item.decision] ?? item.decision} → ${item.verdict === "missed" ? "missed" : "wrong"} (office: ${statusLabel(item.outcome_status)})`}
              {item.review_note ? ` · “${item.review_note}”` : ""}
            </li>)}</ul>
          </div>}
        </>}
    </div>
  </details>;
}

type ApproverOption = NonNullable<JobStartStatus["approver_options"]>[number];

/**
 * Admin only: who gets the AI pop-ups and may accept them. Admins are ticked (none
 * ticked = every Admin); each Processor is switched on or off (20261231002900).
 */
function ApproverEditor({ options, onSaved }: { options: ApproverOption[]; onSaved: () => void }) {
  const [chosen, setChosen] = useState<string[] | null>(null);
  const [reason, setReason] = useState("");
  const [saving, setSaving] = useState(false);
  const selected = chosen ?? options.filter((option) => option.selected).map((option) => option.id);
  const toggle = (id: string) => setChosen(selected.includes(id) ? selected.filter((value) => value !== id) : [...selected, id]);
  const admins = options.filter((option) => option.role === "admin");
  const processors = options.filter((option) => option.role === "processor");
  const save = async () => {
    if (saving || !chosen) return;
    setSaving(true);
    try {
      await saveJobStartApprovers({ approverIds: chosen, reason });
      setChosen(null); setReason(""); onSaved(); toast.success("AI approvers saved");
    } catch (error) { toast.error(error instanceof Error ? error.message : "Could not save the AI approvers"); }
    finally { setSaving(false); }
  };
  return <fieldset className="space-y-3 rounded-lg border p-3">
    <legend className="px-1 text-sm font-medium">AI approvers</legend>
    <p className="text-xs text-muted-foreground">Only these people get the AI pop-ups (Tech Conversate Cx, Job in Progress, Payment Pending) and can accept them or mark them wrong.</p>
    <div role="group" aria-label="Admin approvers" className="space-y-1">
      <p className="text-xs font-medium">Admins <span className="font-normal text-muted-foreground">(tick none for every Admin)</span></p>
      <div className="grid gap-1 sm:grid-cols-2">
        {admins.map((option) => <label key={option.id} className="flex items-center gap-2 text-sm">
          <input type="checkbox" className="h-4 w-4" checked={selected.includes(option.id)} onChange={() => toggle(option.id)} />
          {option.name} <span className="text-xs text-muted-foreground">Admin</span>
        </label>)}
      </div>
    </div>
    {processors.length > 0 && <div role="group" aria-label="Processor approvers" className="space-y-1">
      <p className="text-xs font-medium">Processors <span className="font-normal text-muted-foreground">(on = gets the AI pop-ups)</span></p>
      <div className="grid gap-1 sm:grid-cols-2">
        {processors.map((option) => <div key={option.id} className="flex items-center justify-between gap-2 rounded-md border px-2 py-1 text-sm">
          <span>{option.name}</span>
          <Switch checked={selected.includes(option.id)} onCheckedChange={() => toggle(option.id)} aria-label={`AI pop-ups for ${option.name}`} />
        </div>)}
      </div>
    </div>}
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
  const [autoTc, setAutoTc] = useState<boolean | null>(null);
  const [autoJip, setAutoJip] = useState<boolean | null>(null);
  const [autoPp, setAutoPp] = useState<boolean | null>(null);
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
    void client.invalidateQueries({ queryKey: ["job-start-scorecard"] });
    void client.invalidateQueries({ queryKey: ["leads"] });
    void client.invalidateQueries({ queryKey: ["lead"] });
  };
  const discard = () => { setMode(null); setAutoTc(null); setAutoJip(null); setAutoPp(null); setDraftRevision(null); setReason(""); };
  const startDraft = () => setDraftRevision((previous) => previous ?? query.data?.changed_at ?? null);
  const dirty = mode !== null || autoTc !== null || autoJip !== null || autoPp !== null;
  const save = async () => {
    if (!query.data || saving || !dirty) return;
    setSaving(true);
    try {
      // Only the automatic moves the Admin changed are sent; the server keeps the rest.
      await configureJobStartMonitor({ mode: mode ?? query.data.mode, reason, expectedChangedAt: draftRevision ?? query.data.changed_at,
        ...(autoTc === null ? {} : { autoTechConversate: autoTc }), ...(autoJip === null ? {} : { autoJobInProgress: autoJip }), ...(autoPp === null ? {} : { autoPaymentPending: autoPp }) });
      discard(); refresh(); toast.success("AI Job in Progress setting saved");
    } catch (error) { toast.error(error instanceof Error ? error.message : "Could not save the setting"); }
    finally { setSaving(false); }
  };
  const data = query.data;
  return <details className="rounded-xl border bg-card p-4" onToggle={(event) => setOpen(event.currentTarget.open)}>
    <summary className="cursor-pointer font-semibold">AI Job in Progress</summary>
    <div className="mt-4 space-y-4">
      <p className="text-sm text-muted-foreground">For <strong>Scheduled</strong>, <strong>Tech Conversate Cx</strong> and <strong>Job in Progress</strong> jobs once the appointment time has passed. AI reads the technician's chat and the customer's chat in Quo (texts and calls). When the <strong>technician and the customer both</strong> say they talked, the job moves to <strong>Tech Conversate Cx</strong>; when only one side says it (60%), the <strong>AI approvers</strong> get an approval pop-up. When the technician or the customer says the <strong>work has started</strong> (arrived, on site, working), the job moves to <strong>Job in Progress</strong> — a call or "on my way" is not enough. When the <strong>technician</strong> says the job is <strong>completed</strong>, it moves to <strong>Payment Pending</strong> (Job in Progress jobs are checked for this for 14 days). A problem (no answer, no-show, cancel, reschedule) changes nothing. Moves made by AI carry an <strong>AI</strong> marker. The agreed schedule never changes.</p>
      {query.isError ? <p role="alert" className="text-sm text-destructive">{query.error.message} <Button variant="outline" size="sm" onClick={refresh}>Retry</Button></p>
        : !data ? <p role="status">Loading…</p> : <>
          <p className="text-sm">Setting: <strong>{MODE_LABELS[data.mode]}</strong> · {data.daily_checks}/{data.daily_limit} AI checks today</p>
          {data.mode === "on" && <p className="text-sm">Automatic: Tech Conversate Cx <strong>{data.auto_tech_conversate ? "yes" : "no (approval)"}</strong> · Job in Progress <strong>{data.auto_job_in_progress ? "yes" : "no (approval)"}</strong> · Payment Pending <strong>{data.auto_payment_pending ? "yes" : "no (approval)"}</strong>. Work started or a completion said after a reported problem always waits for approval.</p>}
          <p className="text-sm">AI approvals: <strong>{approverNames(data)}</strong>{data.approvers_default ? " (all Admins and the Processors switched on)" : ""}. Only they get the AI pop-ups and can move a job from an AI suggestion. Anyone allowed can still change a status by hand.</p>
          {data.ingestion_paused && <p role="status" className="text-sm text-destructive">Quo ingestion is paused. No checks or status changes run.</p>}
          {data.cooldown_until && Date.parse(data.cooldown_until) > Date.now() && <p role="status" className="text-sm">AI provider cooldown until {formatDateTime(data.cooldown_until)}.</p>}
          {data.can_configure && <div className="space-y-2 rounded-lg border p-3">
            {draftRevision && draftRevision !== data.changed_at && <p role="alert" className="text-sm text-destructive">Another Admin changed this setting. Discard your draft to see it. Off always works.</p>}
            <Label htmlFor="job-start-mode">Mode</Label>
            <select id="job-start-mode" className={selectClass} value={mode ?? data.mode} onChange={(event) => { startDraft(); setMode(event.target.value as JobStartMode); }}>
              {(Object.keys(MODE_LABELS) as JobStartMode[]).map((key) => <option key={key} value={key}>{MODE_LABELS[key]}</option>)}
            </select>
            <fieldset className="space-y-1">
              <legend className="text-sm font-medium">Automatic in mode On</legend>
              <label className="flex items-center gap-2 text-sm"><input type="checkbox" className="h-4 w-4" checked={autoTc ?? data.auto_tech_conversate}
                onChange={(event) => { startDraft(); setAutoTc(event.target.checked); }} />Tech Conversate Cx when the technician and the customer both say they talked</label>
              <label className="flex items-center gap-2 text-sm"><input type="checkbox" className="h-4 w-4" checked={autoJip ?? data.auto_job_in_progress}
                onChange={(event) => { startDraft(); setAutoJip(event.target.checked); }} />Job in Progress when the work has started (arrived, on site, working)</label>
              <label className="flex items-center gap-2 text-sm"><input type="checkbox" className="h-4 w-4" checked={autoPp ?? data.auto_payment_pending}
                onChange={(event) => { startDraft(); setAutoPp(event.target.checked); }} />Payment Pending when the technician says completed</label>
              <p className="text-xs text-muted-foreground">Unticked moves send an approval to the AI approvers instead. Check AI accuracy below before ticking one.</p>
            </fieldset>
            <Label htmlFor="job-start-reason">Reason for the change</Label>
            <Textarea id="job-start-reason" value={reason} maxLength={2000} onChange={(event) => setReason(event.target.value)} />
            <div className="flex gap-2">
              <Button disabled={saving || reason.trim().length < 10 || !dirty} onClick={() => { void save(); }}>{saving ? "Saving…" : "Save setting"}</Button>
              {draftRevision && <Button variant="ghost" disabled={saving} onClick={discard}>Discard draft</Button>}
            </div>
          </div>}
          {data.can_configure && data.approver_options && <ApproverEditor options={data.approver_options} onSaved={refresh} />}
          {data.can_configure && <Scorecard />}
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
