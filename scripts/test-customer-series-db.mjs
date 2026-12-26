// Exact SQL files against disposable embedded Postgres, never the linked project.
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { pathToFileURL, fileURLToPath } from "node:url";
import path from "node:path";
const root = fileURLToPath(new URL("../", import.meta.url));
const installation = process.argv[2];
if (!installation) throw new Error("Usage: node scripts/test-customer-series-db.mjs <PGlite installation directory>");
const require = createRequire(import.meta.url);
const { PGlite } = await import(pathToFileURL(require.resolve("@electric-sql/pglite", { paths: [path.resolve(installation)] })).href);
const sql = (file) => readFile(path.join(root, file), "utf8");
const db = new PGlite();
try {
  await db.exec(await sql("supabase/tests/fixtures/atomic_payment_workflow.sql"));
  await db.exec(await sql("supabase/tests/fixtures/customer_series_number.sql"));
  const migration = await sql("supabase/migrations/20261231003300_customer_series_number.sql");
  await db.exec(migration);
  await db.exec(migration);
  const results = (await db.exec(await sql("supabase/tests/185_customer_series_number.sql")))
    .flatMap((result) => result.rows).filter((row) => typeof row.name === "string" && typeof row.result === "string");
  console.table(results);
  if (results.length < 36 || results.some((row) => row.result !== "PASS")) throw new Error("Customer # SQL behavioral checks failed");
  console.log(`${results.length} SQL checks passed; exact migration applied twice. Shared project untouched.`);
} catch (error) {
  console.error("Isolated Customer # SQL failed:", error.code ?? "", error.message, error.where ?? "");
  process.exitCode = 1;
} finally {
  await db.close();
}
