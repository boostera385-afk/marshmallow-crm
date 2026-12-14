---
name: supabase-apply
description: Apply approved Marshmallow migrations and deploy Edge Functions to Supabase project kxiqholnmhkwhdkhtopp via the CLI. Use ONLY when the user explicitly says to apply/deploy in this session.
---

# Apply migrations / deploy Edge Functions

Target: **`kxiqholnmhkwhdkhtopp`** — shared production. Confirm the exact list
of files/functions with the user before running anything.

## 0. Setup (once per machine)
- `npm install` if `node_modules/` is missing (CLI comes from devDependency `supabase`).
- `npx supabase login` (interactive — ask the user to run `! npx supabase login`).
- `npm run sb:link`.

## 1. Migrations
**Never** `db push` or `db reset` — remote history is diverged and would replay
hundreds of old entries.

For each approved file, in timestamp order:
1. Read the file. Confirm it is idempotent, has header + rollback, and contains no
   `UPDATE public.leads`.
2. Apply exactly as written:
   `npx supabase db query --file supabase/migrations/<file>.sql --linked`
3. Verify with a read-only query (e.g. `pg_policy`, `pg_proc`, `information_schema`)
   that the object exists as expected.
4. Run the matching read-only harness in `supabase/tests/` if one exists. Write-based
   harnesses need separate approval.
Stop at the first failure and report; do not improvise fixes on production.

If the schema changed, regenerate types and commit them with the change:
`npx supabase gen types --linked --lang typescript --schema public > src/integrations/supabase/types.ts`

## 2. Edge Functions
`npx supabase functions deploy <name> --project-ref kxiqholnmhkwhdkhtopp --use-api`
- Keep `verify_jwt` exactly as in `supabase/config.toml`; do not add `--no-verify-jwt`
  unless config says so.
- New secrets: ask the user; never echo values.
- Verify: `npx supabase functions list --project-ref kxiqholnmhkwhdkhtopp`
  (version bumped, ACTIVE).

## 3. Record it
Add to `CHANGELOG.md` "Unreleased" and `docs/DAILY_UPDATES.md`:
`<date>: applied <migration files>; deployed <functions> (vN)`.
Remind the user of what is still separate: Lovable **Publish**, Donut ZIP reload.
