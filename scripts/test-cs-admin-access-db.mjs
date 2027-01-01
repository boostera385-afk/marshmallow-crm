// Exact migration (applied twice) and behavioral harnesses on disposable embedded Postgres. Never connects to Supabase.
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
import path from "node:path";
const installation = process.argv[2];
if (!installation) throw new Error("Usage: node scripts/test-cs-admin-access-db.mjs <PGlite installation directory>");
const require = createRequire(import.meta.url);
const { PGlite } = await import(pathToFileURL(require.resolve("@electric-sql/pglite", { paths: [path.resolve(installation)] })).href);
const root = fileURLToPath(new URL("../", import.meta.url));
const sql = (file) => readFile(path.join(root, "supabase", file), "utf8");
const MIGRATION = "migrations/20261231004400_cs_admin_cancellations_and_coverage.sql";

async function suite({ fixtures, migrations, prepare = "", harnesses }) {
  const db = new PGlite();
  try {
    for (const file of fixtures) await db.exec(await sql(`tests/fixtures/${file}.sql`));
    for (const file of migrations) await db.exec(await sql(`migrations/${file}.sql`));
    // Each fixture carries only its own tables; the migration also replaces functions
    // that read others, so their bodies are not checked against missing tables here.
    await db.exec(`SET check_function_bodies = off; CREATE SCHEMA IF NOT EXISTS marshmallow_private; ${prepare}`);
    await db.exec(await sql(MIGRATION));
    await db.exec(await sql(MIGRATION));
    const results = [];
    for (const [file, expected] of harnesses) {
      const checks = (await db.exec(await sql(`tests/${file}.sql`))).flatMap((r) => r.rows)
        .filter((r) => typeof r.name === "string" && typeof r.result === "string");
      results.push(...checks.map((check) => ({ harness: file.slice(0, 3), ...check })));
      if (checks.length !== expected) results.push({ harness: file.slice(0, 3), name: `expected ${expected} checks, got ${checks.length}`, result: "FAIL" });
    }
    return results;
  } finally { await db.close(); }
}

const results = (await Promise.all([
  suite({
    fixtures: ["atomic_payment_workflow", "cancellation_review"],
    migrations: ["20261214000000_partial_paid_requests", "20261231000000_atomic_payment_workflow", "20261231000300_payment_workflow_non_retryable_conflicts",
      "20261231003200_payment_method", "20261231003800_close_abandoned_payment_requests", "20261231003900_atomic_cancellation_review"],
    prepare: "CREATE TRIGGER enforce_paid_status_rules BEFORE UPDATE ON public.leads FOR EACH ROW EXECUTE FUNCTION public.enforce_paid_status_rules();",
    // 192 again: the earlier review rules must survive this migration.
    harnesses: [["192_atomic_cancellation_review", 21], ["220_cs_admin_cancellation_review", 13]],
  }),
  suite({
    fixtures: ["copilot"],
    migrations: ["20261013045711_marshmallow_copilot", "20261013062924_copilot_rls_policy_efficiency", "20261014034546_copilot_pilot_readiness_and_briefs", "20261015060558_copilot_current_feature_access"],
    prepare: "ALTER TABLE public.leads ADD COLUMN IF NOT EXISTS coverage_level text, ADD COLUMN IF NOT EXISTS coverage_area_label text, ADD COLUMN IF NOT EXISTS number_name text;",
    harnesses: [["114_copilot_current_features", 19], ["221_cs_admin_coverage_report", 16], ["223_cs_admin_access_readonly", 6]],
  }),
  suite({
    fixtures: ["notifications"],
    migrations: ["20261206000000_notification_access_on_read", "20261207000000_notification_server_sender", "20261208000000_notification_lifecycle_retention", "20261209000000_operators_no_quote_cancellation_alerts"],
    harnesses: [["154_notification_lifecycle", 17], ["222_cs_admin_cancellation_alerts", 3]],
  }),
])).flat();
console.table(results);
if (results.some((row) => row.result !== "PASS")) { console.error("CS Admin access SQL checks failed"); process.exitCode = 1; }
else console.log(`${results.length} SQL checks passed; exact migration applied twice. Shared project untouched.`);
