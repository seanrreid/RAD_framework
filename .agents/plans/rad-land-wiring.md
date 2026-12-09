# Plan: rad land — wire landing into the deliver spine
Created: 2026-12-09
Author: developer
Status: complete
Completed-At: 2026-12-09T22:31:40.131Z
Approved-By: sean@torchcodelab.com
Approved-At: 2026-12-09T21:55:43.525Z
Recorded-By: sean@torchcodelab.com
Branch: rad/rad-land-wiring
Source-Author: none (no source issue)
Source-Comments: none

## Context
`scripts/land.sh`, the `settings.land` flag (`resolveLand()`, `RAD_LAND`) and `landed` as a delivery marker (`isDeliveryMarker`, phase `delivered`) are on main, but nothing calls them: every deliver run still ends in `open-pr.sh` and a `pr-opened` event. This plan connects them. When land is enabled, the spine runs `land.sh` instead of `open-pr.sh`; a clean landing appends `landed` and publishes a `record landed` commit to the default branch, an ineligible run (`land.sh` exit 3) falls back to the PR path in the same run, and any other failure stops the run. With land off (the default) every event sequence and script call stays byte-for-byte what it is today.

## Scope
| In scope | Out of scope |
|---|---|
| Spine `land` option: post-check branching, `landed` event with base/head SHAs, fail-closed stop on every other outcome | `rad revert-land` rollback command and its audit trail (plan `rad-land-revert`) |
| Finish port: a land publish step (`record landed`, plain fast-forward push to the default branch, no review label) | Cleanup of the stale `'no pr-opened event'` reason string (plan `rad-land-revert`) |
| `record-pr` guard: any delivery marker is terminal | Any change to `scripts/land.sh`, `harness/events.js` or the consumers (already merged) |
| `cli.js` plumbing: `SCRIPT_ARGS` entry, `resolveLand()` into the spine, delivered re-run routing, landed success output | Labeling the issue on landing; a digest of landed commits; an auto-merge PR variant |
| Docs: state-store, daily workflow, configuration | Changing golden fixtures: the default (land off) path must not alter them |

## Acceptance Criteria
1. With land off or absent, the spine, CLI and finish port produce the same event sequence and script calls as today; every existing test and golden fixture (`spine-golden`, `core-golden`, `store-golden`, `cli-commands-golden`) passes unchanged.
2. With land on and `land.sh` exiting 0 with a final stdout line `landed base=<40-hex> head=<40-hex>`, the post-check tail is `[check-scope, beforePr, land.sh, afterLand]`, a `landed` event with `data: { base, head }` is appended, no `pr-opened` is appended, and `open-pr.sh` never runs.
3. With land on and `land.sh` exiting 3 (not eligible), `open-pr.sh` runs and `pr-opened` is appended exactly as today in the same run; no `landed` event is appended.
4. With land on and `land.sh` exiting any other non-zero, or exiting 0 without a parseable final `landed` line, the run stops `finish-failed` with the reason in `detail`; no `landed`, no `pr-opened`, and `open-pr.sh` does not run. The exit-0-but-unparseable case says the push may already have happened and names the base branch to inspect.
5. The land publish step commits `events.jsonl` and the execution logs with subject `record landed` and pushes to the default branch with a plain fast-forward push (no force option), without labeling the issue `review`. If it fails, the run reports delivered-but-unpublished (`afterPr: true`) and appends nothing after the marker.
6. A delivered re-run whose marker is `landed` re-runs the land publish step, not the PR publish step; `rad record-pr` refuses when the history already holds any delivery marker, including `landed`.
7. `harness/cli.js` maps `scripts/land.sh` in `SCRIPT_ARGS` (an unmapped script still throws), passes `resolveLand()` into the spine, and a landed run's success output names `landed base=<sha> head=<sha>` instead of a PR link.
8. `docs/harness-state-store.md`, `docs/daily-workflow.md` and `docs/configuration.md` describe the landed path, its exit-code handling and that it is off by default.

## Agent Scope
Research used one `Explore` sub-agent (5 of 10 searches) over main after `rad-land-core` and `rad-land-event` merged. Role scope: architect. No out-of-scope agents are required.

## Files in Scope
| File | Lines | Change |
|------|-------|--------|
| harness/spine.js | 110-116, 340-345, 1300-1352, 1425-1440 | `land` option; `runPostChecks` branches on land; parse the `landed` line; append `landed` or `pr-opened` |
| harness/test/spine-finish.test.js | 1-200 | Land cases: success, exit 3 fallback, other non-zero, unparseable line, tail order |
| harness/deliver-finish.js | 100-172 | Land publish variant (`record landed`, plain fast-forward push, no review label); parametrize the hard-coded `pr-opened` message |
| harness/test/deliver-finish.test.js | 1-200 | Land publish cases: success, rejected push, no force, no label |
| harness/record-pr.js | 4-12, 80-92 | Guard treats any delivery marker as terminal |
| harness/test/record-pr.test.js | 1-120 | Refuses on `landed` |
| harness/cli.js | 376-387, 1728-1740, 1912-1940, 2059-2070, 2323-2352, 2413-2431 | `SCRIPT_ARGS` entry, `resolveLand()` into `buildSpineArgs`, delivered re-run routing, landed success output |
| harness/test/cli.test.js | 1-400 | Land plumbing and landed re-run cases |
| docs/harness-state-store.md | 40-70, 120-126 | Landed sequence and the `record landed` commit |
| docs/daily-workflow.md | 260-275, 415-425 | The land path, its fallback and default-off status |
| docs/configuration.md | 43-99 | `settings.land` / `RAD_LAND` now takes effect in `rad deliver` |

## Program Design
Key signatures:
- `deliverSpine({ ..., land: boolean = false })` — absent/false is today's behavior.
- `parseLandedLine(stdout) -> { base, head } | null` in `harness/spine.js`: last non-empty line must match `^landed base=([0-9a-f]{40}) head=([0-9a-f]{40})$`.
- `makeFinishPort(opts)` gains `afterLand: () => Promise<{ ok: true, data } | { ok: false, detail }>` beside `beforePr`/`afterPr`.

Control flow in `runPostChecks` (land on):
1. `check-scope.sh`; failure stops `post-check` as today.
2. `finish.beforePr()` (marks the plan complete and publishes to the work branch, so `land.sh` lands a tip that already contains it).
3. `sh('scripts/land.sh', feature)`:
   - status 0 and `parseLandedLine` ok: `finishRun` appends `landed { base, head }`, then runs `finish.afterLand()`.
   - status 3: fall through to `open-pr.sh`, then `pr-opened` and `finish.afterPr()` exactly as today.
   - any other status, or status 0 with no parseable line: `stopRun({ stopped: 'finish-failed', detail })`.

File-tree diff: no files added; eleven edited.

## Execution Notes

### Do Not Touch
- scripts/land.sh and scripts/test-land.sh — merged building block; if its argv or output contract needs a change, stop and raise it
- harness/events.js, harness/transitions.js, harness/gates.js, gates.yaml, and the read-side consumers — already updated by `rad-land-event`
- harness/test/fixtures/*-golden.json — the default path must not change them; a diff there means land leaked into the default path
- scripts/open-pr.sh, scripts/detect-deliver-pr.sh, scripts/rad-status.sh, scripts/deliver-gate-hook.mjs, .github/workflows/ci.yml — no change expected; a landed run simply opens no PR

### Key Files
- scripts/land.sh — read its header for the argv contract (`--plan`, `--base`, `--remote`, `--verify`) and exit codes before writing the `SCRIPT_ARGS` entry
- harness/spine.js — `runPostChecks`, `finishRun`, `stopRun`, the `finish` port docs
- harness/cli.js — `SCRIPT_ARGS`, `makeSpineScriptPort`, `buildSpineArgs`, `concludeDeliver`, delivered re-run
- harness/test/spine-finish.test.js — stub `sh`/`finish` pattern (`makeFinish`, `postCheckTail`) to copy
- harness/config.js — `resolveLand()`

### Reminders
- The spine stays pure: all I/O through the injected `sh` and `finish` ports; `land` defaults false.
- Never append an event after the `delivered` phase: an `afterLand` failure is reported in the result only (`afterPr: true`).
- `land.sh` output reaches the spine through the `sh` port result (`{ status, stdout, stderr }`); do not re-read git state in the spine.
- Run deliver with `RAD_WAVE_TIMEOUT_SECONDS=1800 RAD_VERIFY_TIMEOUT_SECONDS=1800`. Wave 1 touches three independent modules; keep each task within its own files.
- Name any golden/fixture file a task has to touch in the plan before touching it (undeclared files fail the scope gate).
- This plan edits `harness/`, so it delivers through `open-pr.sh`, not through land.

## Wave Plan

### Wave 1 — parallel
Tasks in this wave can run in parallel.

#### Task 1.1: Spine land branching
File: harness/spine.js:110-116, 340-345, 1300-1352, 1425-1440, harness/test/spine-finish.test.js:1-200
What: Add the `land` option (default false) and `parseLandedLine`. In `runPostChecks` run `check-scope`, `beforePr`, then `land.sh` when land is on, with the status 0 / 3 / other handling in Program Design; `finishRun` appends `landed` or `pr-opened` and runs `afterLand` or `afterPr`. Extend `spine-finish.test.js` with stub-driven cases: success (tail order, event data, no `open-pr.sh`), exit 3 fallback, other non-zero, exit 0 with empty/garbled/short-SHA/extra-leading-lines stdout, land off unchanged.
Validate: AC#1, AC#2, AC#3, AC#4 — `node --test harness/test/spine-finish.test.js harness/test/spine.test.js harness/test/spine-characterization.test.js` passes and no golden fixture changes.

#### Task 1.2: Land publish step in the finish port
File: harness/deliver-finish.js:100-172, harness/test/deliver-finish.test.js:1-200
What: Add `afterLand` to `makeFinishPort`: commit `events.jsonl` and the execution logs with subject `record landed`, then plain fast-forward push to the default branch (no force flag, no `review` label), failures wrapped with `asPortStep` into `{ ok: false, detail }`. Parametrize the hard-coded `pr-opened` message at line 134. Extend `deliver-finish.test.js`: success, push rejected (detail names the branch), missing events log, and a guard that no force option appears in the git args.
Validate: AC#5 — `node --test harness/test/deliver-finish.test.js` passes, including the existing `record pr-opened` subject assertions unchanged.

#### Task 1.3: record-pr treats landed as terminal
File: harness/record-pr.js:4-12, 80-92, harness/test/record-pr.test.js:1-120
What: Make the "already recorded" guard refuse for any delivery marker (`isDeliveryMarker`, imported from `harness/events.js`), update the guard message and header comment, and add tests for `landed` present, `pr-opened` present, both, and neither.
Validate: AC#6 — `node --test harness/test/record-pr.test.js` passes with the `landed` cases.

### Wave 2 — sequential
Depends on: Wave 1 complete

#### Task 2.1: CLI plumbing
File: harness/cli.js:376-387, 1728-1740, 1912-1940, 2059-2070, 2323-2352, 2413-2431, harness/test/cli.test.js:1-400
What: Add the `scripts/land.sh` entry to `SCRIPT_ARGS` (and `SCRIPT_ARG_KEYS`) using the argv contract in land.sh's header; read `resolveLand()` and pass `land` through `buildSpineArgs`; wire `afterLand` into the finish port when land is on; route the delivered re-run to the land publish step when the delivered marker is `landed`; print `landed base=<sha> head=<sha>` in the success output instead of a PR link; update the cosmetic `wave-complete/pr-opened` message. Extend `cli.test.js`: land plumbing on/off, an unmapped script still throws, a delivered-landed re-run uses `afterLand`, success output for a landed run.
Validate: AC#6, AC#7 — `node --test harness/test/cli.test.js harness/test/cli-commands-characterization.test.js harness/test/resume.test.js` passes with golden fixtures unchanged.

#### Task 2.2: Document the landed path
File: docs/harness-state-store.md:40-70, 120-126, docs/daily-workflow.md:260-275, 415-425, docs/configuration.md:43-99
What: Document the landed event sequence and the `record landed` commit, the exit-code handling (0 landed, 3 falls back to the PR, anything else stops), the failure mode of a landed push with an unpublished `landed` event and how to recover (re-run `rad deliver`), and that land is off by default and only `Tier: light` plans outside `.rad/`, `harness/` and `scripts/` can use it.
Validate: AC#8 — `grep -n "record landed" docs/harness-state-store.md` and `grep -n "RAD_LAND" docs/configuration.md docs/daily-workflow.md` show the entries.

Verify: exec bash scripts/verify-all.sh

## Tests to Write
- [ ] spine land success, exit 3 fallback, other non-zero, unparseable `landed` line, tail order, land-off unchanged — harness/test/spine-finish.test.js
- [ ] `afterLand` success, rejected push, no force option, no review label — harness/test/deliver-finish.test.js
- [ ] record-pr refuses on `landed` and `pr-opened` — harness/test/record-pr.test.js
- [ ] land plumbing, unmapped-script guard, landed re-run routing, landed success output — harness/test/cli.test.js

## Non-Goals
- The `rad revert-land` rollback command, a `reverted` event type and its audit trail (plan `rad-land-revert`)
- Renaming the `'no pr-opened event'` reason string (plan `rad-land-revert`)
- Any change to `land.sh`, the events vocabulary, transitions or gates
- Enabling land by default, labeling issues on landing, or an auto-merge PR variant

## Out-of-Scope Dependencies
None. Depends on the merged `rad-land-core` (#352) and `rad-land-event` (#353).

## Risks
- **Code lands before the `landed` event is recorded.** `land.sh` pushes first; the `landed` event and its `record landed` commit follow as a second push to the default branch. If that second push fails, the code is on the default branch with no recorded event. This is the existing `afterPr` shape: the run reports delivered-but-unpublished, appends nothing after the marker, and a delivered re-run re-publishes.
- **Unparseable output after a successful push.** `land.sh` exiting 0 without a parseable line means the push may have happened with no event to record. The run fails closed and names the base branch to inspect; it never guesses SHAs.
- **Direct pushes bypass server-side checks.** Mitigated by default-off, `land.sh`'s own eligibility rules, and verify plus approval-integrity before every push.
- **Wave 1 breadth.** Three independent modules in one wave; if it times out, split by task rather than raising the limit again.
- **Golden fixtures** pin the PR path. A diff in any of them means land leaked into the default path and is a defect, not a fixture update.
