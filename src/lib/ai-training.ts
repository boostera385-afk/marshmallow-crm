import { z } from "zod";
import { supabase } from "@/integrations/supabase/client";

// AI decision training (migration 20261231001600): Admin-only monitor.
const count = z.number().int();
const total = z.object({ kind: z.enum(["status", "tag"]), source: z.enum(["human", "ai", "system"]), origin: z.enum(["live", "history"]),
  total: count, last_30_days: count, reverted: count });
const top = z.object({ kind: z.enum(["status", "tag"]), from_value: z.string().nullable(), to_value: z.string().nullable(), total: count, reverted: count });
const shadow = z.object({ kind: z.enum(["status", "tag"]), from_value: z.string().nullable(), to_value: z.string(), total: count,
  match: count, mismatch: count, pending: count, no_human_change: count, avg_minutes_earlier: z.number().nullable() });
const schema = z.object({
  recording: z.boolean(), installed_at: z.string(), changed_at: z.string(),
  totals: z.array(total), top: z.array(top), exam_size: count, active_prompts: count, shadow: z.array(shadow),
});
export type AiTrainingStatus = z.infer<typeof schema>;
export type AiShadowRule = z.infer<typeof shadow>;

async function call(input: Record<string, string | number | boolean>): Promise<unknown> {
  // Not in the generated types until the migration is applied and types are regenerated;
  // the response is validated below instead.
  const { data, error } = await supabase.rpc("ai_training_monitor" as never, { p_input: input } as never);
  if (error) {
    if (error.code === "42883" || error.code === "PGRST202") throw new Error("AI training is not installed yet. Ask Admin to apply the migration.");
    throw new Error(error.message || "AI training is unavailable. Retry.");
  }
  return data;
}

const added = z.object({ saved: z.literal(true), added: count });
export const fetchAiTraining = async () => schema.parse(await call({ action: "status" }));
export const setAiTrainingRecording = async (input: { recording: boolean; reason: string; expectedChangedAt: string }) =>
  z.object({ saved: z.literal(true) }).parse(await call({ action: "configure", ...input }));
export const backfillAiTraining = async () => added.parse(await call({ action: "backfill" }));
export const freezeAiExam = async (perRule = 20) => added.parse(await call({ action: "freeze_exam", perRule }));

/** Share of judged shadow predictions a person agreed with; null until something was judged. */
export function shadowAccuracy(rule: Pick<AiShadowRule, "match" | "mismatch">): number | null {
  const judged = rule.match + rule.mismatch;
  return judged ? Math.round((rule.match / judged) * 100) : null;
}

/** A rule may be proposed for Trial only with 30+ judged predictions and none wrong. */
export function readyForTrial(rule: Pick<AiShadowRule, "match" | "mismatch">): boolean {
  return rule.mismatch === 0 && rule.match >= 30;
}

export const transitionLabel = (from: string | null, to: string | null) =>
  `${(from ?? "none").replace(/_/g, " ")} → ${(to ?? "none").replace(/_/g, " ")}`;
