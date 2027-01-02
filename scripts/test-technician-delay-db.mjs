// Disposable embedded Postgres only: never connects to Supabase or customer records.
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
import path from "node:path";
if (!process.argv[2]) throw new Error("Usage: node scripts/test-technician-delay-db.mjs <PGlite installation directory>");
const root = fileURLToPath(new URL("../", import.meta.url));
const require = createRequire(import.meta.url);
const { PGlite } = await import(pathToFileURL(require.resolve("@electric-sql/pglite", { paths: [path.resolve(process.argv[2])] })).href);
const sql = (file) => readFile(path.join(root, file), "utf8");
const db = new PGlite();
const EXPECTED = 68;
try {
  for (const file of ["fixtures/lead_contact_events", "fixtures/customer_mood", "fixtures/technician_delay_alert"]) await db.exec(await sql(`supabase/tests/${file}.sql`));
  await db.exec(await sql("supabase/migrations/20261127061235_lead_contact_events.sql"));
  for (const file of ["20261231004500_technician_delay_alert"]) {
    const migration = await sql(`supabase/migrations/${file}.sql`);
    await db.exec(migration);
    await db.exec(migration);
  }
  const checks = (await db.exec(await sql("supabase/tests/211_technician_delay_alert.sql"))).flatMap((r) => r.rows).filter((r) => r.name && r.result);
  for (const check of checks) console.log(`${check.result}  ${check.name}`);
  if (checks.length !== EXPECTED || checks.some((c) => c.result !== "PASS")) throw new Error(`Technician delay checks failed (${checks.length}/${EXPECTED} ran)`);
  console.log(`${EXPECTED} checks passed; exact migrations applied twice. Shared project untouched.`);
} finally { await db.close(); }
