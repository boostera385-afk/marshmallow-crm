// Disposable, network-free Postgres validation. Never connects to Supabase.
// Usage: node scripts/test-job-start-db.mjs <PGlite installation directory>
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { pathToFileURL, fileURLToPath } from "node:url";
import path from "node:path";

const root = fileURLToPath(new URL("../", import.meta.url));
const installation = process.argv[2];
if (!installation) throw new Error("Usage: node scripts/test-job-start-db.mjs <PGlite installation directory>");
const require = createRequire(import.meta.url);
const { PGlite } = await import(pathToFileURL(require.resolve("@electric-sql/pglite", { paths: [path.resolve(installation)] })).href);
const sql = (file) => readFile(path.join(root, file), "utf8");
const db = new PGlite();
try {
  for (const file of ["supabase/tests/fixtures/update_requests.sql", "supabase/tests/fixtures/workflow_inbox.sql", "supabase/tests/fixtures/job_start.sql",
    "supabase/migrations/20261013082939_get_cx_update_requests.sql", "supabase/migrations/20261120001000_tech_update_requests_and_followups.sql",
    "supabase/migrations/20261121001000_fix_update_request_notification_uuid.sql"]) await db.exec(await sql(file));
  // Dependencies, then the migration under test twice (idempotent re-apply).
  for (const file of ["supabase/migrations/20261020065810_workflow_resolution_notifications.sql", "supabase/migrations/20261020070343_schedule_confirmation_monitor.sql",
    "supabase/migrations/20261130000000_ai_schedule_confirmation.sql", "supabase/migrations/20261201000000_ai_schedule_confirmation_calls.sql",
    "supabase/migrations/20261231001200_ai_job_in_progress.sql", "supabase/migrations/20261231001200_ai_job_in_progress.sql",
    "supabase/migrations/20261231001300_ai_job_in_progress_trial.sql", "supabase/migrations/20261231001300_ai_job_in_progress_trial.sql",
    "supabase/migrations/20261231001500_ai_job_in_progress_customer_rule.sql", "supabase/migrations/20261231001500_ai_job_in_progress_customer_rule.sql",
    "supabase/migrations/20261231001600_ai_decision_training.sql", "supabase/migrations/20261231001600_ai_decision_training.sql",
    // Real alert sender and lifecycle trigger, then the hold, the new rules (twice) and the resume.
    "supabase/tests/fixtures/job_start_notifications.sql",
    "supabase/migrations/20261207000000_notification_server_sender.sql", "supabase/migrations/20261208000000_notification_lifecycle_retention.sql",
    "supabase/migrations/20261231001800_hold_ai_job_in_progress.sql",
    "supabase/migrations/20261231001900_ai_job_status_resume.sql", "supabase/migrations/20261231001900_ai_job_status_resume.sql",
    "supabase/migrations/20261231002000_resume_ai_job_in_progress.sql", "supabase/migrations/20261231002000_resume_ai_job_in_progress.sql",
    "supabase/migrations/20261231002100_ai_status_explain.sql", "supabase/migrations/20261231002100_ai_status_explain.sql",
    // Customer rule fix + Trial approvals (twice). The Trial switch (002200) runs
    // after the harnesses written for mode On, before 171.
    "supabase/migrations/20261231002300_ai_job_customer_rule_and_trial_approvals.sql",
    "supabase/migrations/20261231002300_ai_job_customer_rule_and_trial_approvals.sql"]) await db.exec(await sql(file));
  for (const file of ["supabase/tests/165_ai_job_in_progress.sql", "supabase/tests/166_ai_job_in_progress_trial.sql", "supabase/tests/167_ai_job_in_progress_customer_rule.sql",
    "supabase/tests/168_ai_decision_training.sql", "supabase/tests/169_ai_job_status_resume.sql",
    "supabase/tests/170_ai_status_explain.sql", "supabase/migrations/20261231002200_ai_job_trial_after_review.sql",
    "supabase/migrations/20261231002200_ai_job_trial_after_review.sql", "supabase/tests/171_ai_job_customer_rule_trial_approvals.sql",
    // AI approvers (twice): 171 covers the Admin + Processor approvals before it.
    "supabase/migrations/20261231002500_ai_job_approvers.sql", "supabase/migrations/20261231002500_ai_job_approvers.sql",
    "supabase/tests/172_ai_job_approvers.sql",
    // Check log, noise fixes and per-rule automatic moves (twice); then the
    // approvers harness again on the new functions (171 predates approvers), then 173.
    "supabase/migrations/20261231002800_ai_job_check_log_and_noise_fixes.sql",
    "supabase/migrations/20261231002800_ai_job_check_log_and_noise_fixes.sql",
    "supabase/tests/172_ai_job_approvers.sql", "supabase/tests/173_ai_job_check_log.sql",
    // Tech Conversate Cx, work started, emergencies, Processors approve (twice), then 174.
    "supabase/migrations/20261231002900_tech_conversate_cx_status.sql",
    "supabase/migrations/20261231002900_tech_conversate_cx_status.sql",
    "supabase/tests/174_tech_conversate_cx.sql", "supabase/migrations/20261231003000_job_start_verified_evidence.sql",
    "supabase/migrations/20261231003000_job_start_verified_evidence.sql", "supabase/tests/175_job_start_verified_evidence.sql",
    // One check per burst of messages (twice), then 187.
    "supabase/migrations/20261231003700_job_start_quiet_wait.sql", "supabase/migrations/20261231003700_job_start_quiet_wait.sql",
    "supabase/tests/187_job_start_quiet_wait.sql"]) {
    if (file.includes("/migrations/")) { await db.exec(await sql(file)); continue; }
    const results = await db.exec(await sql(file));
    const checks = results.flatMap((result) => result.rows).filter((row) => typeof row.name === "string" && typeof row.result === "string");
    console.table(checks);
    if (!checks.length || checks.some((row) => row.result !== "PASS")) throw new Error(`Behavioral harness failed: ${file}`);
    console.log(`${file}: ${checks.length} PASS; shared project untouched.`);
  }
} catch (error) {
  console.error("Isolated SQL validation failed:", error.code ?? "", error.message, error.where ?? "");
  process.exitCode = 1;
} finally { await db.close(); }
