# Plan: rad land — core script, eligibility and config flag
Created: 2026-12-09
Author: developer
Status: complete
Completed-At: 2026-12-09T20:51:59.639Z
Approved-By: sean@torchcodelab.com
Approved-At: 2026-12-09T20:12:09.221Z
Recorded-By: sean@torchcodelab.com
Branch: rad/rad-land-core
Source-Author: none (no source issue)
Source-Comments: none

## Context
Every deliver run ends by opening a PR (`scripts/open-pr.sh`), so even a small, low-risk change waits for a human PR review. This plan adds the standalone building blocks for a trunk-based alternative: a `scripts/land.sh` that verifies, syncs with the default branch by merge, re-checks approval integrity and fast-forwards the default branch, plus the eligibility rule and a default-off config flag. It does NOT wire `land` into the deliver spine; that is the follow-up plan `rad-land-wiring`. Merging (not rebasing) keeps the approval commit an ancestor of the landed tip, so `check-approval-integrity.sh` is reused unchanged.

## Scope
| In scope | Out of scope |
|---|---|
| `scripts/land.sh` and its `scripts/test-land.sh` fixture | Spine/event wiring (`landed` event, transitions, finish port) — plan `rad-land-wiring` |
| Land-eligibility rule: `Tier: light` and no declared path under `.rad/`, `harness/`, `scripts/` | Rollback/revert command (needs the recorded `landed` event) |
| `settings.land` boolean config flag (default off) with `RAD_LAND` env override, docs | Read-side consumers of `pr-opened` (metrics, digest, human-corrections) |
| A narrow `path_is_land_excluded` helper in `scripts/lib/plan-paths.sh` | Daily digest of landed commits; auto-merge PR variant |

## Acceptance Criteria
1. `scripts/land.sh` exits 3 and performs no git write (no merge, no push) unless the land flag is on, the plan header has `Tier: light`, and the plan declares at least one path and none under `.rad/`, `harness/` or `scripts/`. A missing, empty or malformed Tier line, an unreadable plan, and a plan with zero declared paths are all refused.
2. When the verify command (run through `scripts/check-verify.sh`, honoring `RAD_VERIFY_TIMEOUT_SECONDS`) fails or times out, `land.sh` exits non-zero and pushes nothing.
3. When `origin/<base>` is already an ancestor of the branch tip, `land.sh` pushes `HEAD` to `<base>` as a fast-forward and prints one final machine-readable line `landed base=<pre-push base sha> head=<pushed sha>`.
4. When `origin/<base>` has moved, `land.sh` merges it into the branch (never rebases, never force-pushes), re-runs verify and `scripts/check-approval-integrity.sh` on the merged tip, then pushes. A merge conflict runs `git merge --abort`, leaves the branch as it was, exits non-zero and pushes nothing.
5. If `check-approval-integrity.sh` fails on the tip to be landed, nothing is pushed. If the push is rejected because `<base>` moved again, `land.sh` exits non-zero, uses no force option, and changes nothing on the remote.
6. `settings.land` is a validated boolean in `harness/config.js` (default false, non-boolean rejected with a named error), overridable by `RAD_LAND`, shown by `rad config settings` and documented in `docs/configuration.md`.
7. `path_is_land_excluded` matches exactly `.rad/`, `harness/` and `scripts/` prefixes and does not match `.claude/`, `.agents/skills/` or ordinary source paths.

## Agent Scope
Research used one `Explore` sub-agent (5 of 10 searches). Role scope: architect (spine/events/scripts surfaces). No out-of-scope agents are required.

## Files in Scope
| File | Lines | Change |
|------|-------|--------|
| scripts/land.sh | 1-220 | New. Eligibility, verify, merge-sync, approval re-check, fast-forward push, final `landed` line |
| scripts/test-land.sh | 1-320 | New fixture: temp repo with a local bare remote covering every AC and edge case |
| scripts/lib/plan-paths.sh | 100-115 | Add `RAD_LAND_EXCLUDED_PATTERN` and `path_is_land_excluded` beside the self-protected matcher |
| scripts/test-plan-paths.sh | 1-60 | Extend with `path_is_land_excluded` cases |
| harness/config.js | 20-35, 150-172, 474-545 | Add `land` to `SETTINGS_KEYS`, boolean validation, seed/order, `RAD_LAND` precedence |
| harness/test/config.test.js | 1-60 | Extend: default false, boolean validation, env override |
| docs/configuration.md | 43-99 | Document `settings.land` and `RAD_LAND` |
| harness/cli.js | 4115-4135 | Add the `land: 'RAD_LAND'` entry to `SETTING_ENV_VARS` so `rad config settings` honors the override; no other change to this file |
| harness/test/cli.test.js | 1-400 | Update the `rad config settings` expectations for the new `land` row |

## Program Design
Key signatures:
- `scripts/land.sh --plan <path> [--base <branch>] [--remote <name>]` — exit codes: 0 landed, 1 mechanical failure (verify, approval, merge conflict, push rejected), 2 usage, 3 not eligible. Last stdout line on success: `landed base=<sha> head=<sha>`.
- `path_is_land_excluded <path>` in `scripts/lib/plan-paths.sh` — returns 0 when the path is under `.rad/`, `harness/` or `scripts/`.

Control flow in `land.sh`:
1. Resolve flag (`node harness/cli.js config get settings.land`, `RAD_LAND` wins), `plan_tier`, `plan_scope_paths`; any failure to resolve means refuse (exit 3).
2. `git fetch <remote> <base>`; record `BASE_BEFORE=$(git rev-parse <remote>/<base>)`.
3. Run verify through `check-verify.sh`. Fail means exit 1.
4. If `<remote>/<base>` is not an ancestor of `HEAD`: `git merge --no-edit <remote>/<base>`; on conflict `git merge --abort` and exit 1; then re-run verify.
5. Run `scripts/check-approval-integrity.sh` on the tip. Fail means exit 1.
6. `git push <remote> HEAD:<base>` (plain push, never force); rejection means exit 1.
7. Print `landed base=$BASE_BEFORE head=$(git rev-parse HEAD)`.

File-tree diff: `+ scripts/land.sh`, `+ scripts/test-land.sh` (both mode 100755); the other files are edits.

## Execution Notes

### Do Not Touch
- harness/gates.js — pure gate fold; the `approved` gate is unchanged
- harness/events.js, harness/transitions.js, harness/spine.js — wiring belongs to plan `rad-land-wiring`
- harness/cli.js — except the single `SETTING_ENV_VARS` entry for `land`; all other wiring belongs to plan `rad-land-wiring`
- scripts/open-pr.sh, harness/record-pr.js — the non-light and hand-finished paths stay byte-identical
- scripts/check-approval-integrity.sh — reused as is; extend it only if the merge approach proves insufficient, and then in a separate plan
- scripts/check-events-append-only.sh, scripts/check-ledger-append-only.sh

### Key Files
- scripts/open-pr.sh — script conventions (exit codes, readonly constants, bash 3.2 array args)
- scripts/check-approval-integrity.sh — read its header for the exact arguments and exit codes before calling it
- scripts/check-verify.sh and scripts/verify-all.sh — verify entry points and timeout handling
- scripts/lib/plan-paths.sh — `plan_tier`, `plan_scope_paths`, `RAD_SELF_PROTECTED_PATTERN` (broader than the land exclusion; do not reuse it)
- harness/config.js — `SETTINGS_KEYS`, `settingsErrors`

### Reminders
- Bash 3.2 compatible: no `mapfile`, no associative arrays; constants are `readonly`. New scripts must be mode 100755 or the shell-safety lint fails CI.
- `scripts/test-land.sh` copies `land.sh`, `lib/plan-paths.sh`, `check-verify.sh` and `check-approval-integrity.sh` into a temp repo; declare any new dependency those scripts gain.
- This plan edits `harness/`, `scripts/` and `.rad/`-adjacent surfaces, so it is architect-review territory and delivers through `open-pr.sh`, not through land.
- Run deliver with `RAD_VERIFY_TIMEOUT_SECONDS=1800`.

## Wave Plan

### Wave 1 — parallel
Tasks in this wave can run in parallel.

#### Task 1.1: Config flag `settings.land`
File: harness/config.js:20-35, 150-172, 474-545, harness/cli.js:4115-4135, harness/test/cli.test.js:1-400
What: Add `land` to `SETTINGS_KEYS` with a boolean validator in `settingsErrors` (default false, non-boolean rejected with a named error), seed and order it in `seedSettings`/`orderedKeys`, resolve `RAD_LAND` over config over default, and extend `harness/test/config.test.js` (default false, true, non-boolean rejected, env override wins). Add `land: 'RAD_LAND'` to `SETTING_ENV_VARS` in `harness/cli.js` (nothing else in that file) and update the `rad config settings` expectations in `harness/test/cli.test.js` for the new row. Document the key and env var in `docs/configuration.md`.
Validate: AC#6 — `node --test harness/test/config.test.js` passes with the new cases; `node harness/cli.js config validate` rejects `settings: { land: "yes" }`.

#### Task 1.2: Land-excluded path matcher
File: scripts/lib/plan-paths.sh:100-115
What: Add `readonly RAD_LAND_EXCLUDED_PATTERN` (prefixes `.rad/`, `harness/`, `scripts/` only) and `path_is_land_excluded`, then extend `scripts/test-plan-paths.sh` with matching cases (`harness/x.js`, `scripts/a.sh`, `.rad/config.yml`) and non-matching cases (`.claude/commands/x.md`, `.agents/skills/a.md`, `src/app.js`, empty string).
Validate: AC#7 — `bash scripts/test-plan-paths.sh` passes.

### Wave 2 — sequential
Depends on: Wave 1 complete

#### Task 2.1: Write the failing land fixture
File: scripts/test-land.sh:1-320
What: Build the fixture against a temp repo with a local bare remote, before `land.sh` exists. Cases: flag off; plan with no Tier line; `Tier: standard`; malformed Tier; unreadable plan; zero declared paths; a declared path under `harness/`, `scripts/` and `.rad/`; verify failing; verify timing out; base unmoved (fast-forward, `landed` line has both SHAs); base moved (merge, re-verify, push); merge conflict (branch and remote untouched, merge aborted); approval-integrity failing; push rejected after a concurrent push to base (no force used). Mode 100755.
Validate: AC#1, AC#2, AC#3, AC#4, AC#5 — the fixture exists, is executable and fails for the right reason (missing `land.sh`) before Task 2.2.

#### Task 2.2: Implement scripts/land.sh
File: scripts/land.sh:1-220
What: Implement the control flow in Program Design: eligibility refusal (exit 3), fetch, verify via `check-verify.sh`, merge-sync with abort on conflict, re-verify, `check-approval-integrity.sh`, plain push, final `landed` line. Header comment documents usage and the exit-code table; constants are `readonly`; no `|| true` without a logged reason. Mode 100755.
Validate: AC#1, AC#2, AC#3, AC#4, AC#5 — `bash scripts/test-land.sh` passes, and `bash scripts/lint-shell-safety.sh` and `bash scripts/test-bash32-parse.sh` pass.

Verify: exec bash scripts/verify-all.sh

## Tests to Write
- [ ] land.sh eligibility refusals, verify failure/timeout, fast-forward, merge-sync, conflict, approval failure, push rejection — scripts/test-land.sh
- [ ] path_is_land_excluded matching and non-matching paths — scripts/test-plan-paths.sh
- [ ] settings.land default, validation and RAD_LAND override — harness/test/config.test.js
- [ ] `rad config settings` lists `land` and honors RAD_LAND — harness/test/cli.test.js

## Non-Goals
- Wiring land into the deliver spine, the `landed` event or any transition change (plan `rad-land-wiring`)
- A rollback/revert command, which needs the recorded `landed` event
- Changing `check-approval-integrity.sh`, `open-pr.sh` or `record-pr.js`
- A rebase-based sync, `--force-with-lease`, or an auto-merge PR variant
- A daily digest of landed commits

## Out-of-Scope Dependencies
None. The follow-up plan `rad-land-wiring` depends on this one.

## Risks
- A merge commit lands on the default branch when the base moved; history is non-linear for those features. Accepted by the architect (merge over rebase) to keep the approval-ancestry check unchanged.
- The default branch is pushed directly, bypassing server-side required checks. `land.sh` therefore refuses unless the flag is explicitly on, and the flag defaults off.
- Between the final fetch and the push, another push to the base can win; the push is rejected (fast-forward only) and the run fails closed with nothing changed remotely.
- If `check-approval-integrity.sh` rejects a merged tip for an unforeseen reason, landing is blocked, not bypassed; fall back to `open-pr.sh`.
