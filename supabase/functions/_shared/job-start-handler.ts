import { parseJobStartBatch, type JobStartCheck, type JobStartResult } from "./job-start.ts";

export interface JobStartDb {
  rpc(name: "claim_job_start_checks" | "finish_job_start_check", args?: { p_input: Record<string, unknown> }): PromiseLike<{
    data: unknown; error: { message: string } | null;
  }>;
}

/**
 * Cron worker (no user JWT): claim due Scheduled jobs, assess each one, and hand
 * the result to finish_job_start_check, which alone decides and changes status.
 * The response carries counts only, never customer data.
 */
export function createJobStartHandler(deps: {
  authenticate: (req: Request) => Promise<JobStartDb | null>;
  assess: (job: JobStartCheck) => Promise<JobStartResult>;
}) {
  const reply = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status, headers: { "Content-Type": "application/json", "Cache-Control": "no-store" } });
  return async (req: Request) => {
    if (req.method !== "POST") return reply({ error: "Use POST" }, 405);
    try {
      const db = await deps.authenticate(req);
      if (!db) return reply({ error: "Worker authentication required" }, 401);
      const claim = await db.rpc("claim_job_start_checks");
      if (claim.error) return reply({ error: "Could not claim job checks" }, 503);
      const batch = parseJobStartBatch(claim.data);
      let saved = 0, failed = 0, stale = 0, limited = false;
      for (const job of batch.rows) {
        // Sequential, bounded: a 429 stops further provider calls in this batch
        // and the database starts a cooldown.
        let result: JobStartResult;
        try { result = limited ? { decision: "unavailable", reason: "Provider cooldown; retry later.", provider_status: 429 } : await deps.assess(job); }
        catch { result = { decision: "unavailable", reason: "Assessment failed. No status change." }; }
        if (result.provider_status === 429) limited = true;
        const finish = await db.rpc("finish_job_start_check", { p_input: {
          lead_id: job.lead_id, lease: job.lease, generation: job.generation, mode: batch.mode,
          config_changed_at: batch.config_changed_at, job_context: job.job_context, result, provider_status: result.provider_status,
        } });
        if (finish.error) failed++;
        else if (finish.data !== true) stale++;
        else saved++;
        if (result.decision === "unavailable") failed++;
      }
      // Partial provider failures are explicit, never a misleading healthy 200.
      return reply({ mode: batch.mode, total: batch.rows.length, saved, failed, stale }, failed ? 503 : 200);
    } catch { return reply({ error: "Job start worker unavailable" }, 503); }
  };
}
