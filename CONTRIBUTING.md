# Contributing — dsh-proactive-compaction

> The full development specification lives in [AGENTS.md](AGENTS.md) (highest priority). This file covers the collaboration workflow only.

## Getting started

Follow [the local build instructions](docs/INSTALL.md) in a separate checkout. Use Node.js 22.15 or later for the full test suite. Run `npm ci --legacy-peer-deps`, optionally `npm run build:native`, then `npm run build`. Run `npm run typecheck` and `npm test` before linking the directory.

- No `as any`, no `@ts-ignore`; tests use ESM static imports.
- Every bug fix ships with a regression test (AGENTS.md §4).
- `acp-kernel` upgrades follow the manual SOP in AGENTS.md §4b — don't bump the version yourself.

## Writing for readers

Assume the reader sees your PR title, description, and commit message for the first time — no internal jargon, no abbreviations. PR title = one sentence on what changed and what problem it fixes; PR description = problem → cause → fix → verification. Plain, however, never means lossy: keep the precise anchors (function names, parameter names, file paths, line numbers) verbatim — they are the grep-able evidence. See AGENTS.md §4 (Plain-language writing).

## Commit convention

Use the PR title as the squash commit subject on `master`. Follow one of the formats below.

| Kind | Format | Use |
|---|---|---|
| Feature | `(feat) <summary>` | new functionality (e.g. `(feat) tier-2/3 block distillation — …`) |
| Fix | `(fix) <summary>` | bug fixes |
| Refactor | `(refactor) <summary>` | internal restructuring, no behavior change |
| Test | `(test) <summary>` | tests only |
| Chore | `(chore) <summary>` | tooling / process (CI, deps, scripts) |
| Docs | `docs: <summary>` | docs only (README / docs/ / AGENTS.md) |
| Release | `release vX.Y.Z` | the release commit (strictly per AGENTS.md §5) |

`<summary>` is a single informative sentence without a trailing period.

Check the title locally using `node scripts/check-pr-title.mjs "<title>"`.

## Opening a PR

1. Branch off `master` (`git switch -c <your-branch> master`).
2. Commit freely inside the branch.
3. Open the PR with a **title** following the convention above — it becomes the main-branch commit message.
4. Run the checks above locally. If building the native addon, test both `ACP_NATIVE=off` and `ACP_NATIVE=required`.
5. Merging is **human-only**. Per AGENTS.md §5, an Agent must never merge any PR.

## Source-only backup

This personal fork uses GitHub for source and tags. Build and verify locally, then link the checkout through the DSH plugin manager. Keep `dist/`, native binaries and dependencies local. There is no remote build or registry publication. See AGENTS.md §5 for the tagging procedure.

## Issue triage automation (labels → Roadmap project)

`.github/workflows/issue-triage.yml` keeps the GitHub Project「dsh-proactive-compaction Roadmap」in sync with issue labels:

- **sync job** — when an issue is opened, labeled, or unlabeled, it is added to project #1 (idempotently), and the label currently applied maps to project fields: `priority: P0/P1/P2/backlog` → the Priority single-select field; `upstream-pending` → a pointer in the Upstream text field (see `docs/upstream-tracker.md`). Only the label from the triggering event is synced — other labels are left untouched.
- **watch-upstream job** — a daily cron compares the upstream PRs referenced in `docs/upstream-tracker.md` and in issue bodies (links of the form `acp-kernel/pull/<n>`); when an upstream PR is merged, the issue gets the `upstream-merged` label and an SOP comment. Requires `docs/upstream-tracker.md` to exist (skipped otherwise).

Both jobs write to the project via a repository secret **GH_PROJECT_TOKEN** — a fine-grained PAT with the user-level **Projects → Read and write** permission (Project V2 GraphQL mutations need more than the default `GITHUB_TOKEN`). To activate the automation, add the secret under Settings → Secrets and variables → Actions. Without it, the workflow prints a notice and exits 0 (CI stays green; project fields are simply not updated).
