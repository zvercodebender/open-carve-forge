---
name: work-github-issue
description: Pick up open GitHub issues labeled status:todo, transition status labels (status:todo -> status:in-progress -> status:in-review), implement on a dedicated branch from main, open a PR with Closes #<num>, and run the Rancher Ollama PR review.
---

# GitHub `status:todo` Issue Workflow Skill

Run this end-to-end workflow whenever the user asks to pick up, work on, or complete GitHub issues in the `status:todo` queue (or references a specific GitHub issue number `#<num>`):

## 1. Discover Queued `status:todo` Issues
- Query GitHub for open issues labeled `status:todo`:
  ```bash
  gh issue list --state open --label "status:todo" --json number,title,labels,url
  ```
- If zero issues have `status:todo`, inform the user and stop (do not invent work from unlabeled issues).
- If the user asks for *"the next todo issue"*, pick the lowest-numbered (or highest-priority) `status:todo` issue. If the user asks to *"complete all todo issues"*, process them one at a time, each on its own clean branch from `main` (never stack unrelated features on the same branch unless strictly dependent).
- Read the full issue description and any comments before designing the change:
  ```bash
  gh issue view <num> --json number,title,body,labels,comments
  ```

## 2. Sync `main`, Branch, and Mark `status:in-progress`
- Sync local `main` to `origin/main` (`git fetch origin --prune && git checkout -B main origin/main`) when clean.
- Create a descriptive branch referencing the issue number:
  - Features / enhancements: `feat/issue-<num>-<short-slug>`
  - Bugs: `fix/issue-<num>-<short-slug>`
- Transition the GitHub issue label so the queue reflects active work:
  ```bash
  gh issue edit <num> --remove-label "status:todo" --add-label "status:in-progress"
  ```

## 3. Implement with Full Project Guardrails
- Read `docs/ARCHITECTURE_CONTEXT.md` and satisfy every checklist item and acceptance criterion in the GitHub issue body.
- Follow all applicable workspace skills automatically:
  - `cam-ts-qa` for any `src/cam/` or `src/workers/` change
  - `add-job-setting` for any new or modified persisted setting
  - `cad-ui-design` for any UI layout, control, modal, or viewport change
  - `cam-security-review` for importers, `.ocf`/template parsing, `grbl.ts`, file dialogs, or `package.json`
  - `docs-sync` to synchronize `README.md`, `docs/ARCHITECTURE_CONTEXT.md`, `docs/guides/*`, TSDoc comments, **and move the completed item to `## Completed on main` in `docs/ROADMAP.md`**
  - `docs-screenshots` if visible workspace panels or 3D viewport visuals changed noticeably

## 4. Verify Before Opening the PR
Run the full local QA gate and fix every error before committing:
```bash
npm run typecheck && npm test && npm run build
```

## 5. Commit, Push, Open PR, and Run Ollama AI Review
1. Commit changes cleanly on the issue branch and push to GitHub:
   ```bash
   git push -u origin <branch>
   ```
2. Open the Pull Request against `main` via `gh pr create`, including `Closes #<num>` in the PR body so GitHub automatically closes the issue on merge:
   ```bash
   gh pr create --base main --head <branch> --title "..." --body-file <body.md>
   ```
3. Run the Rancher Ollama PR reviewer and post the review comment directly onto the PR:
   ```bash
   npm run review:pr -- <PR_NUMBER> --post
   ```
   *(Uses `$OLLAMA_HOST` and `$OLLAMA_MODEL`, defaulting to `qwen2.5-coder:3b`. If the Ollama server is temporarily unreachable, report a clear warning without discarding the PR.)*
4. Transition the issue label to `status:in-review`:
   ```bash
   gh issue edit <num> --remove-label "status:in-progress" --add-label "status:in-review"
   ```
5. Return the live PR URL, CI/QA verification summary, and Ollama review status to the user. Never merge into `main` locally unless explicitly instructed.
