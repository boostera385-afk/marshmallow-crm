---
name: daily-update
description: Start-of-day catch-up for Marshmallow. Pulls main, explains in plain language what changed since the last daily entry, flags migrations / Edge Functions that may still need applying or deploying, and appends a dated entry to docs/DAILY_UPDATES.md.
---

# Daily update

Read-only except for `git pull` and the log file. Do not apply, deploy, or commit
unless the user asks afterwards.

1. **Sync**: `git status` (stop and report if there are uncommitted changes that
   a pull would touch), then `git checkout main && git pull --ff-only`.
2. **Find the last entry**: read the newest `## YYYY-MM-DD` heading in
   `docs/DAILY_UPDATES.md`. Use that date (or the last 7 days if the file is empty)
   as the start point.
3. **Collect changes since then**:
   - `git log --since=<date> --format="%h %ad %an %s" --date=short main`
   - merged PRs: `gh pr list --state merged --search "merged:>=<date>" --limit 50`
   - open PRs: `gh pr list --state open`
   - new/changed files under `supabase/migrations/`, `supabase/functions/`,
     `tmp_extension/quo-crm-extension/`: `git diff --stat <old-sha>..HEAD -- <path>`
   - `CHANGELOG.md` "Unreleased" section.
4. **Backend status** (only if the CLI is linked; skip quietly otherwise):
   `npx supabase functions list --project-ref kxiqholnmhkwhdkhtopp` and compare
   updated dates with the latest commit touching each function folder. Remember the
   migration history is diverged, so `migration list` is a hint, not proof —
   rely on rollout notes in docs / CHANGELOG for what was applied.
5. **Write the summary** for the user in simple English:
   - **What changed** (grouped: features, fixes, database, Donut extension)
   - **Still pending** (migrations to apply, functions to deploy, Lovable Publish,
     Donut ZIP version to install)
   - **Open PRs / branches waiting**
   - **Suggested next steps** (max 3)
6. **Append** the same summary to `docs/DAILY_UPDATES.md` under
   `## <today YYYY-MM-DD>` (newest at top, below the intro). Do not commit it
   unless the user asks.
