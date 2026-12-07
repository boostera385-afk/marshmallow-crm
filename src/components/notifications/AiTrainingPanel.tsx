import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { useAuth } from "@/contexts/AuthContext";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { formatDateTime } from "@/lib/date-time-format";
import {
  backfillAiTraining, fetchAiTraining, freezeAiExam, readyForTrial, setAiTrainingRecording, shadowAccuracy, transitionLabel,
  type AiTrainingStatus,
} from "@/lib/ai-training";

const KEY = ["ai-training"];

function Totals({ data }: { data: AiTrainingStatus }) {
  const sum = (kind: "status" | "tag", source: "human" | "ai" | "system") =>
    data.totals.filter((t) => t.kind === kind && t.source === source).reduce((n, t) => n + t.total, 0);
  const history = data.totals.filter((t) => t.origin === "history").reduce((n, t) => n + t.total, 0);
  const reverted = data.totals.reduce((n, t) => n + t.reverted, 0);
  return <ul className="grid gap-1 text-sm sm:grid-cols-2">
    <li>Status changes by people: <strong>{sum("status", "human")}</strong></li>
    <li>Tag changes by people: <strong>{sum("tag", "human")}</strong></li>
    <li>Changes by AI: <strong>{sum("status", "ai") + sum("tag", "ai")}</strong></li>
    <li>Automatic (no user): <strong>{sum("status", "system") + sum("tag", "system")}</strong></li>
    <li>From past history: <strong>{history}</strong></li>
    <li>Undone within 48h (not used as lessons): <strong>{reverted}</strong></li>
  </ul>;
}

/** Admin only: training data spans every lead. */
export default function AiTrainingPanel() {
  const { user, role } = useAuth();
  const client = useQueryClient();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState<"recording" | "backfill" | "exam" | null>(null);
  const [reason, setReason] = useState("");
  const query = useQuery({ queryKey: [...KEY, user?.id], queryFn: fetchAiTraining, enabled: role === "admin" && open });
  if (role !== "admin") return null;
  const data = query.data;
  const run = async (action: "recording" | "backfill" | "exam") => {
    if (busy || !data) return;
    setBusy(action);
    try {
      if (action === "recording") {
        await setAiTrainingRecording({ recording: !data.recording, reason, expectedChangedAt: data.changed_at });
        setReason(""); toast.success(data.recording ? "Recording stopped" : "Recording started");
      } else if (action === "backfill") {
        toast.success(`Added ${(await backfillAiTraining()).added} past status changes`);
      } else {
        toast.success(`Added ${(await freezeAiExam()).added} examples to the exam`);
      }
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not save. Retry.");
    } finally {
      setBusy(null); void client.invalidateQueries({ queryKey: KEY });
    }
  };
  return <details className="rounded-xl border bg-card p-4" onToggle={(event) => setOpen(event.currentTarget.open)}>
    <summary className="cursor-pointer font-semibold">AI training</summary>
    <div className="mt-4 space-y-4">
      <p className="text-sm text-muted-foreground">Every status and tag change is saved as an example of how the team decides. A change undone within 48 hours is not used. Later, AI will predict silently (it changes nothing) and each prediction is compared with what a person did. A rule can be proposed for Trial only after 30 agreements and no disagreement.</p>
      {query.isError ? <p role="alert" className="text-sm text-destructive">{query.error.message} <Button variant="outline" size="sm" onClick={() => { void query.refetch(); }}>Retry</Button></p>
        : !data ? <p role="status">Loading…</p> : <>
          <p className="text-sm">Recording: <strong>{data.recording ? "On" : "Off"}</strong> · since {formatDateTime(data.installed_at)} · Exam: {data.exam_size} examples · Active AI instructions: {data.active_prompts}</p>
          <Totals data={data} />
          <section aria-label="Most common decisions">
            <h3 className="text-sm font-semibold">Most common decisions by people (30 days)</h3>
            {data.top.length ? <ul className="mt-1 space-y-1 text-sm">{data.top.map((t) =>
              <li key={`${t.kind}-${t.from_value}-${t.to_value}`}>{t.kind === "tag" ? "Tag" : "Status"}: {transitionLabel(t.from_value, t.to_value)} · {t.total}{t.reverted ? ` (${t.reverted} undone)` : ""}</li>)}</ul>
              : <p role="status" className="text-sm text-muted-foreground">No decisions recorded yet.</p>}
          </section>
          <section aria-label="AI shadow scorecard">
            <h3 className="text-sm font-semibold">AI shadow scorecard</h3>
            {data.shadow.length ? <ul className="mt-1 space-y-1 text-sm">{data.shadow.map((s) => {
              const accuracy = shadowAccuracy(s);
              return <li key={`${s.kind}-${s.from_value}-${s.to_value}`}>{s.kind === "tag" ? "Tag" : "Status"}: {transitionLabel(s.from_value, s.to_value)} · agreed {s.match}, disagreed {s.mismatch}{accuracy === null ? "" : ` (${accuracy}%)`}, waiting {s.pending}, no change by a person {s.no_human_change}{s.avg_minutes_earlier ? ` · ${s.avg_minutes_earlier} min earlier on average` : ""}{readyForTrial(s) ? " · ready to propose for Trial" : ""}</li>;
            })}</ul> : <p role="status" className="text-sm text-muted-foreground">No AI predictions yet. The shadow check is a later step.</p>}
          </section>
          <div className="space-y-2 rounded-lg border p-3">
            <div className="flex flex-wrap gap-2">
              <Button variant="outline" disabled={busy !== null} onClick={() => { void run("backfill"); }}>{busy === "backfill" ? "Adding…" : "Add past status history"}</Button>
              <Button variant="outline" disabled={busy !== null} onClick={() => { void run("exam"); }}>{busy === "exam" ? "Adding…" : "Freeze exam examples"}</Button>
            </div>
            <Label htmlFor="ai-training-reason">Reason to {data.recording ? "stop" : "start"} recording</Label>
            <Textarea id="ai-training-reason" value={reason} maxLength={2000} onChange={(event) => setReason(event.target.value)} />
            <Button variant={data.recording ? "destructive" : "default"} disabled={busy !== null || reason.trim().length < 10} onClick={() => { void run("recording"); }}>
              {busy === "recording" ? "Saving…" : data.recording ? "Stop recording" : "Start recording"}
            </Button>
          </div>
        </>}
    </div>
  </details>;
}
