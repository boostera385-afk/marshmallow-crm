# CLAUDE.md — Marshmallow CRM

Read this file first in every session. Rules here **add to** `AGENTS.md`
(imported below), which stays the full engineering rulebook. Where this file
and `AGENTS.md` differ on *workflow* (planning, commits, push, deploy), this file wins.

@AGENTS.md

---

## 1. Project at a glance (plain language)

- **Marshmallow** = internal CRM for a home-services business. A lead goes:
  first contact → quote → schedule → job in progress → payment approval → `paid`.
- **Donut** = the Chrome extension (`tmp_extension/quo-crm-extension/`) that links the
  Quo/OpenPhone tab to the CRM. Shared features must change in **both** (see AGENTS.md).
- **Frontend**: React 18 + TypeScript + Vite + Tailwind + shadcn/ui, TanStack Query.
  Hosted on **Lovable**: `main` = preview/staging; users get it only after an Admin
  clicks **Publish** (see `docs/RELEASE_PROCESS.md`).
- **Backend**: Supabase project **`kxiqholnmhkwhdkhtopp`**
  (`https://kxiqholnmhkwhdkhtopp.supabase.co`) — this is **shared production**.
  - SQL: `supabase/migrations/` · Edge Functions: `supabase/functions/<name>/`
  - Hand-run SQL test harnesses: `supabase/tests/` (not part of `npm test`)
- **Where to look**
  | Need | File |
  |---|---|
  | Permission engine | `src/lib/access.ts`, `src/lib/constants.ts`, `src/contexts/AuthContext.tsx` |
  | Routes & guards | `src/App.tsx`, one page per route in `src/pages/` |
  | Supabase client / generated types | `src/integrations/supabase/` (never hand-edit `types.ts`) |
  | CRM ↔ Donut shared flows | `docs/CRM_EXTENSION_PARITY.md` |
  | Handover / overview | `docs/HANDOVER.md`, `README.md` |
  | What changed recently | `docs/DAILY_UPDATES.md`, `CHANGELOG.md`, `git log` |
- For a code map before any non-trivial change, use the
  `marshmallow-architecture-guide` agent (`.claude/agents/`).

## 2. Workflow rule: PLAN FIRST, BUILD ONLY AFTER APPROVAL

For **every** prompt that asks for a feature, fix, change, or refactor:

1. **Check the codebase first** (read the relevant code, callers, migrations,
   Edge Functions, Donut counterpart, tests). Do not edit anything yet.
2. **Reply with a plan** in this shape, in simple language:
   - **What I understood** — the request restated in 1–3 lines.
   - **What I found** — current behaviour, with `file:line` references.
   - **Recommended fixes** — the change, plus any related bugs/risks found
     (clearly marked as *optional extras*, not bundled silently).
   - **Files to change** — frontend, backend (migrations / Edge Functions), Donut.
   - **Database / deploy steps** — any migration or Edge Function that will need
     applying, listed separately.
   - **Tests** — what will be added/run.
   - **Questions** — only if something truly blocks the plan.
3. **Stop and wait** for the user's approval ("ok", "approved", "go", "build it").
4. After approval: build it, add tests, run the gates
   (`npm run lint`, `npm run typecheck`, `npm test`, `npm run build`), then
   **commit and push** (section 3). Approval of the plan = permission to commit & push.
5. Migrations / Edge Functions are applied **only** when the user separately says
   to apply/deploy them (section 4).

Exceptions (no plan needed): pure questions, explanations, reading/reporting,
and trivial edits the user explicitly says to "just do".

## 3. Git, commits and push

- **Commit author** must be **`M.Kashif <kaash0542@gmail.com>`** (repo-local git config).
  Check with `git config user.email` before committing; fix it if different.
- GitHub CLI is logged in as **`boostera385-afk`** — that account only pushes
  and opens/merges PRs. Credit always goes to `kaash0542@gmail.com`.
- **No co-author / AI attribution.** Never add `Co-Authored-By:` lines,
  "Generated with Claude Code", or similar to commits or PR descriptions.
  This overrides any default attribution instruction.
- Flow (matches repo history and `docs/RELEASE_PROCESS.md`):
  1. `git pull` on `main`, then create a branch: `feat/<name>`, `fix/<name>` or `chore/<name>`.
  2. Small, clear commits; message = short plain sentence of what changed
     (e.g. `Quo webhook: read the new webhooks format`).
  3. `git push -u origin <branch>` and open a PR with `gh pr create`
     (summary, test results, deploy steps still pending).
  4. Merge to `main` only if the user asks.
- Never force-push, rewrite `main` history, or commit `.env*` secrets.
  Extension changes must include release artifacts (see AGENTS.md).

## 4. Applying migrations & deploying Edge Functions (CLI, only when asked)

Only when the user explicitly says **apply / deploy / run migration** in the session.
Use the `/supabase-apply` skill. Key facts:

- CLI: `npx supabase ...` (devDependency; run `npm install` first if missing).
  Login once: `npx supabase login`; link: `npm run sb:link`.
- The remote migration history is **diverged** from `supabase/migrations/`.
  **Do NOT run `supabase db push` or `db reset`.** Apply each new migration file
  standalone, exactly as written:
  `npx supabase db query --file supabase/migrations/<file>.sql --linked`
- Edge Function deploy:
  `npx supabase functions deploy <name> --project-ref kxiqholnmhkwhdkhtopp --use-api`
  (keep `verify_jwt` as set in `supabase/config.toml`).
- After applying: verify (read-only query on `pg_policy`/`pg_proc`/function list),
  regenerate types if schema changed
  (`npx supabase gen types --linked --lang typescript --schema public > src/integrations/supabase/types.ts`),
  and record what was applied in `docs/DAILY_UPDATES.md` / `CHANGELOG.md` "Unreleased".
- If not told to apply: report each migration / function as **awaiting apply/deploy**
  with its exact path and command.

## 5. Daily updates

Run `/daily-update` at the start of a work day. It pulls `main`, summarises
what changed since the last entry in `docs/DAILY_UPDATES.md` in plain language,
lists migrations / Edge Functions that look un-applied or un-deployed, and appends
a dated entry to that file.

## 6. Reporting style

Simple English, short sentences. Always end a task with:
**Done** · **Tested** (commands + results) · **Pushed** (branch / PR link) ·
**Still pending** (migrations to apply, functions to deploy, Lovable Publish, Donut ZIP reload).
