// Exact migration (applied twice) and behavioral harness on isolated embedded Postgres. Never connects to Supabase.
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
import path from "node:path";
const installation = process.argv[2];
if (!installation) throw new Error("Usage: node scripts/test-cs-team-performance-db.mjs <PGlite installation directory>");
const require = createRequire(import.meta.url);
const { PGlite } = await import(pathToFileURL(require.resolve("@electric-sql/pglite", { paths: [path.resolve(installation)] })).href);
const root = fileURLToPath(new URL("../", import.meta.url));
const sql = (file) => readFile(path.join(root, file), "utf8");
const db = new PGlite();
try {
  await db.exec(await sql("supabase/tests/fixtures/cs_team_performance.sql"));
  for (const file of ["20261128000000_cs_team_performance_access", "20261231001400_cs_team_performance_cancelled", "20261231004000_cs_team_performance_trend", "20261231004100_cs_team_performance_tech_conversate"]) {
    const migration = await sql(`supabase/migrations/${file}.sql`);
    await db.exec(migration);
    // The first one cannot be re-applied over the second's wider result, so each is repeated in turn.
    await db.exec(migration);
  }
  for (const [file, expected] of [["170_cs_team_performance", 10], ["171_cs_team_performance_trend", 9]]) {
    const checks = (await db.exec(await sql(`supabase/tests/${file}.sql`))).flatMap((r) => r.rows).filter((r) => r.name && r.result);
    console.table(checks);
    if (checks.length !== expected || checks.some((c) => c.result !== "PASS")) throw new Error(`${file} SQL harness failed`);
  }
  console.log("All checks passed. Shared production untouched.");
} finally { await db.close(); }
