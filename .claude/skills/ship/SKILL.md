---
name: ship
description: Commit and push approved Marshmallow work with the correct author (M.Kashif <kaash0542@gmail.com>), no co-author/AI attribution, on a feature branch, and open a PR. Use after the user approved the plan and the build is done.
---

# Ship (commit + push + PR)

Only after the user approved the plan (CLAUDE.md §2).

1. **Identity check** — must print `kaash0542@gmail.com`:
   `git config user.email`
   If not: `git config user.name "M.Kashif"` and
   `git config user.email "kaash0542@gmail.com"` (repo-local).
2. **Gates** (report real results, never fake green):
   `npm run lint`, `npm run typecheck`, `npm test`, `npm run build`.
   For extension changes also confirm `npm run extension:release` + `extension:check`
   were run and artifacts are staged.
3. **Branch** — if on `main`, create `feat/<name>` / `fix/<name>` / `chore/<name>`.
4. **Stage only the task's files** (`git add <paths>`, never `git add -A` blindly;
   never `.env*`, `tmp`, scratch scripts). Review `git diff --cached --stat`.
5. **Commit** — plain one-line subject (+ optional short body).
   **No `Co-Authored-By`, no "Generated with Claude Code", no AI attribution.**
6. **Push**: `git push -u origin <branch>` (gh is logged in as `boostera385-afk`).
7. **PR**: `gh pr create --base main --title "<subject>" --body "<summary>"` with
   sections: What changed · Tests run · Pending deploy (migrations / functions /
   Publish / Donut). No attribution footer.
8. Verify author: `git log -1 --format="%an <%ae>%n%b"` — must show
   `M.Kashif <kaash0542@gmail.com>` and no trailer. Report the PR link.
