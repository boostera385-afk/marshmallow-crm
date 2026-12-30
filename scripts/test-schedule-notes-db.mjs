// Disposable, network-free Postgres validation. Never connects to Supabase.
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { pathToFileURL, fileURLToPath } from "node:url";
import path from "node:path";

const root = fileURLToPath(new URL("../", import.meta.url));
const installation = process.argv[2];
if (!installation) throw new Error("Usage: node scripts/test-schedule-notes-db.mjs <PGlite installation directory>");
const require = createRequire(import.meta.url);
const { PGlite } = await import(pathToFileURL(require.resolve("@electric-sql/pglite", { paths: [path.resolve(installation)] })).href);
const sql = (file) => readFile(path.join(root, file), "utf8");
const migrations = (names) => names.map((name) => `supabase/migrations/${name}.sql`);
const db = new PGlite();
try {
  for (const file of ["supabase/tests/fixtures/update_requests.sql", "supabase/tests/fixtures/workflow_inbox.sql",
    ...migrations(["20261013082939_get_cx_update_requests", "20261120001000_tech_update_requests_and_followups", "20261121001000_fix_update_request_notification_uuid",
      "20261020065810_workflow_resolution_notifications", "20261020070343_schedule_confirmation_monitor", "20261130000000_ai_schedule_confirmation",
      "20261201000000_ai_schedule_confirmation_calls", "20261202000000_ai_schedule_new_schedule_tag", "20261202010000_schedule_new_alert_compat",
      "20261206000000_notification_access_on_read", "20261231000500_workflow_conflicts_non_retryable"])]) await db.exec(await sql(file));
  // Stand-in for the Copilot visibility check: the status list itself is under test.
  await db.exec("CREATE FUNCTION public.copilot_status_visible(text,text) RETURNS boolean LANGUAGE sql IMMUTABLE AS 'SELECT true'");
  // Twice: both migrations must be idempotent.
  for (let run = 0; run < 2; run++) for (const file of migrations(["20261231003400_quote_approved_awaiting_status", "20261231003500_new_schedule_tag_notes"])) await db.exec(await sql(file));
  for (const file of ["supabase/tests/183_quote_approved_awaiting_and_schedule_notes.sql", "supabase/tests/160_schedule_confirmation_monitor.sql"]) {
    const checks = (await db.exec(await sql(file))).flatMap((result) => result.rows).filter((row) => typeof row.name === "string" && typeof row.result === "string");
    const failed = checks.filter((row) => row.result !== "PASS");
    if (!checks.length || failed.length) { console.table(failed); throw new Error(`Behavioral harness failed: ${file}`); }
    console.log(`${file}: ${checks.length} PASS; shared project untouched.`);
  }
} catch (error) {
  console.error("Isolated SQL validation failed:", error.code ?? "", error.message, error.where ?? "");
  process.exitCode = 1;
} finally { await db.close(); }
