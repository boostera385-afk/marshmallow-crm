// Runs exact SQL files on disposable embedded Postgres, never the linked project.
// Install @electric-sql/pglite outside the repo, then supply its installation dir.
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { pathToFileURL, fileURLToPath } from "node:url";
import path from "node:path";
const root = fileURLToPath(new URL("../", import.meta.url));
const installation = process.argv[2];
if (!installation) throw new Error("Usage: node scripts/test-opr-notes-access-db.mjs <PGlite installation directory>");
const require = createRequire(import.meta.url);
const { PGlite } = await import(pathToFileURL(require.resolve("@electric-sql/pglite", { paths: [path.resolve(installation)] })).href);
const sql = (file) => readFile(path.join(root, file), "utf8");
const db = new PGlite();
const OPR = "18000000-0000-4000-8000-000000000001";
const asOperator = (statement) => db.transaction(async (tx) => {
  await tx.exec(`SET LOCAL ROLE authenticated; SET LOCAL request.jwt.claim.sub = '${OPR}';`);
  return tx.query(statement);
});
try {
  await db.exec(await sql("supabase/tests/fixtures/operator_safe_leads.sql"));
  await db.exec(await sql("supabase/tests/fixtures/opr_notes_access.sql"));

  // The defect: before the migration an operator reads nothing and cannot add.
  if ((await asOperator("SELECT 1 FROM public.lead_notes")).rows.length !== 0) throw new Error("Fixture does not reproduce the read defect");
  const refused = await asOperator(`INSERT INTO public.lead_notes(lead_id,user_id,note_type,content)
    VALUES ('18000000-0000-4000-8000-0000000000a1','${OPR}','opr','x')`).then(() => false, (error) => error.code === "42501");
  if (!refused) throw new Error("Fixture does not reproduce the insert defect");

  const migration = await sql("supabase/migrations/20261231003100_opr_notes_access.sql");
  await db.exec(migration);
  await db.exec(migration);
  const checks = (await db.exec(await sql("supabase/tests/182_opr_notes_access.sql")))
    .flatMap((result) => result.rows).filter((row) => typeof row.name === "string" && typeof row.result === "string");
  console.table(checks);
  if (!checks.length || checks.some((row) => row.result !== "PASS")) throw new Error("OPR notes access checks failed");
  console.log(`Defect reproduced, then ${checks.length} checks passed; migration applied twice. Shared project untouched.`);
} catch (error) {
  console.error("Isolated SQL validation failed:", error.code ?? "", error.message, error.where ?? "");
  process.exitCode = 1;
} finally {
  await db.close();
}
