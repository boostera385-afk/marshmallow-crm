// Runs exact SQL files on disposable embedded Postgres, never the linked project.
// Install @electric-sql/pglite outside the repo, then supply its installation dir.
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { pathToFileURL, fileURLToPath } from "node:url";
import path from "node:path";
const root = fileURLToPath(new URL("../", import.meta.url));
const installation = process.argv[2];
if (!installation) throw new Error("Usage: node scripts/test-lead-photos-delete-db.mjs <PGlite installation directory>");
const require = createRequire(import.meta.url);
const { PGlite } = await import(pathToFileURL(require.resolve("@electric-sql/pglite", { paths: [path.resolve(installation)] })).href);
const sql = (file) => readFile(path.join(root, file), "utf8");
const db = new PGlite();
const runHarness = async (file = "supabase/tests/203_lead_photos_processor_delete.sql") => {
  const results = await db.exec(await sql(file));
  return results.flatMap((result) => result.rows).filter((row) => typeof row.name === "string" && typeof row.result === "string");
};
try {
  await db.exec(await sql("supabase/tests/fixtures/security_audit.sql"));
  await db.exec(await sql("supabase/migrations/20261231000100_security_audit_least_privilege.sql"));
  // Production's row policy before this migration (read 2026-12-03).
  await db.exec(`CREATE POLICY "Admins can delete lead photos" ON public.lead_photos FOR DELETE TO authenticated
    USING (public.has_role((SELECT auth.uid()), 'admin'::public.app_role) OR (uploaded_by IS NOT NULL AND uploaded_by = (SELECT auth.uid())));`);
  const before = (await runHarness()).filter((row) => row.result !== "PASS").map((row) => row.name);
  console.log("Failing before the migration (the defect):", before);
  if (!before.length || before.some((name) => !name.startsWith("Processor:"))) throw new Error("Defect was not reproduced as expected");
  const migration = await sql("supabase/migrations/20261231001100_lead_photos_processor_delete.sql");
  await db.exec(migration);
  await db.exec(migration); // Idempotent.
  const checks = await runHarness();
  console.table(checks);
  if (!checks.length || checks.some((row) => row.result !== "PASS")) throw new Error("SQL behavioral harness failed");
  console.log(`${checks.length} SQL behavior checks passed; migration applied twice to disposable Postgres. Shared project untouched.`);
  // 20261231002400: CS Admin may remove photos too (manager request 2026-12-09).
  const csAdminBefore = (await runHarness("supabase/tests/204_lead_photos_cs_admin_delete.sql")).filter((row) => row.result !== "PASS").map((row) => row.name);
  console.log("Failing before 002400 (CS Admin refused):", csAdminBefore);
  if (!csAdminBefore.length || csAdminBefore.some((name) => !name.startsWith("CS Admin:"))) throw new Error("CS Admin refusal was not reproduced as expected");
  const csAdmin = await sql("supabase/migrations/20261231002400_lead_photos_cs_admin_delete.sql");
  await db.exec(csAdmin);
  await db.exec(csAdmin); // Idempotent.
  const csAdminChecks = await runHarness("supabase/tests/204_lead_photos_cs_admin_delete.sql");
  console.table(csAdminChecks);
  if (!csAdminChecks.length || csAdminChecks.some((row) => row.result !== "PASS")) throw new Error("CS Admin SQL behavioral harness failed");
  console.log(`${csAdminChecks.length} CS Admin checks passed after 002400.`);
} catch (error) {
  console.error("Isolated SQL validation failed:", error.code ?? "", error.message, error.where ?? "");
  process.exitCode = 1;
} finally {
  await db.close();
}
