# Plan: rad land — `landed` as a first-class delivery marker
Created: 2026-12-09
Author: developer
Status: complete
Completed-At: 2026-12-09T21:28:09.932Z
Approved-By: sean@torchcodelab.com
Approved-At: 2026-12-09T21:11:26.427Z
Recorded-By: sean@torchcodelab.com
Branch: rad/rad-land-event
Source-Author: none (no source issue)
Source-Comments: none

## Context
A delivered feature is currently recognized by one event, `pr-opened`, which maps to the terminal `delivered` phase and is counted as the delivery marker by the events folds and by four read-side modules (branch-commits, cycle-metrics, delivery-metrics, human-corrections). The trunk-based `rad land` work will add a second terminal event, `landed`, that replaces `pr-opened` for eligible runs. This plan teaches every consumer about `landed` first, while nothing emits it yet, so the later wiring plan (`rad-land-wiring`) cannot silently drop landed features from metrics. With no `landed` events in any history, every output stays byte-identical to today.

## Scope
| In scope | Out of scope |
|---|---|
| `landed` in the event vocabulary, mapped to the existing `delivered` phase | Emitting `landed` (spine, cli, finish port) — plan `rad-land-wiring` |
| The two events.js folds that look for `pr-opened` (delivered-after-deliver-started, stop-superseded) | `scripts/land.sh`, the `settings.land` flag, eligibility — plan `rad-land-core` |
| Read-side consumers: branch-commits, cycle-metrics, delivery-metrics, human-corrections | The rollback/revert command |
| Docs for the event type in `docs/harness-state-store.md` | Digest of landed commits; any change to gates, the events writer or append-only checks |

## Acceptance Criteria
1. `landed` is a recognized event type whose phase is `delivered`; a history with `deliver-started` followed by `landed` folds to the `delivered` phase exactly as `pr-opened` does.
2. The delivered-after-`deliver-started` fold and the stop-superseded fold both treat a later `landed` the way they treat a later `pr-opened`.
3. After `landed`, `harness/transitions.js` allows no further event except re-approval, exactly as after `pr-opened` (characterized by a test; no change to the rule).
4. `branch-commits`, `cycle-metrics`, `delivery-metrics` and `human-corrections` count a feature with `landed` identically to an otherwise identical feature with `pr-opened` (rework since delivery, cycle time, tokens per delivered feature).
5. A history that contains both `pr-opened` and `landed`, or `landed` before any `deliver-started`, or an empty or non-array history, is handled without double counting, without throwing, and with the same result `pr-opened` alone would give.
6. For histories with no `landed` event, all existing tests pass unchanged and outputs are byte-identical.
7. `docs/harness-state-store.md` lists `landed` among the event types and phases.

## Agent Scope
Research used one `Explore` sub-agent (5 of 10 searches), plus a grep for the exact set of files that mention `pr-opened`. Role scope: architect. No out-of-scope agents are required.

## Files in Scope
| File | Lines | Change |
|------|-------|--------|
| harness/events.js | 15-25, 185-195, 1280-1305, 1330-1346 | Add `landed` to the type docs and `PHASE_BY_TYPE`; extend the two `pr-opened` predicates |
| harness/test/events.test.js | 1-60 | Cases for phase mapping and both folds with `landed` |
| harness/test/transitions.test.js | 1-40 | Characterize that only re-approval may follow `landed` |
| harness/branch-commits.js | 45-65 | Treat `landed` as the delivery marker alongside `pr-opened` |
| harness/test/branch-commits.test.js | 1-40 | `landed` cases |
| harness/cycle-metrics.js | 18-26, 78-88 | Same, for cycle time |
| harness/test/cycle-metrics.test.js | 1-40 | `landed` cases |
| harness/delivery-metrics.js | 18-26 | Same, for tokens per delivered feature |
| harness/test/delivery-metrics.test.js | 1-40 | `landed` cases |
| harness/human-corrections.js | 22-36, 100-110 | Same, for rework since delivery |
| harness/test/human-corrections.test.js | 1-40 | `landed` cases |
| docs/harness-state-store.md | 40-70, 120-126 | Document the event type and phase |
| harness/test/fixtures/core-golden.json | 1-5 | Regenerate the core characterization golden for the new `landed` event type; additive only (new `landed` keys, no existing value changes) |

## Program Design
Key change: one shared predicate in `harness/events.js`, e.g. `export const DELIVERY_MARKER_TYPES = ['pr-opened', 'landed']` and `isDeliveryMarker(event)`, used by the two folds and imported by the four consumers, so a future terminal event is a one-line change instead of another sweep.

Control flow: consumers currently compare `event.type === 'pr-opened'`; each becomes `isDeliveryMarker(event)`. `PHASE_BY_TYPE.landed = 'delivered'` makes `transitions.js` (terminal-phase rule) cover it with no code change.

File-tree diff: no files added; twelve edited.

## Execution Notes

### Do Not Touch
- harness/gates.js and gates.yaml — the gate fold; the `approved` gate is unchanged
- The events writer and append path in harness/events.js, scripts/check-events-append-only.sh, scripts/check-ledger-append-only.sh — `landed` must stay a plain append
- harness/spine.js, harness/cli.js, harness/deliver-finish.js, harness/record-pr.js — emission and the hand-finish guard belong to `rad-land-wiring`
- harness/transitions.js — behavior must come purely from the `delivered` phase mapping; only its test is extended

### Key Files
- harness/events.js — `PHASE_BY_TYPE`, the two folds, and the type docs in the header
- harness/cycle-metrics.js, harness/delivery-metrics.js, harness/branch-commits.js, harness/human-corrections.js — each currently keys on the literal `pr-opened`
- harness/test/insights-cycle-time.test.js, harness/test/insights-rework-load.test.js — downstream consumers of these modules; they must keep passing

### Reminders
- harness/events.js is the fold/writer surface: keep edits to the type docs, the `PHASE_BY_TYPE` entry, the new predicate and the two existing `pr-opened` predicates, and nothing else.
- Run deliver with `RAD_VERIFY_TIMEOUT_SECONDS=1800`.
- This plan edits `harness/`, so it is architect-review territory and delivers through `open-pr.sh`.

## Wave Plan

### Wave 1 — sequential
Tasks in this wave must run in sequence.

#### Task 1.1: `landed` in the event vocabulary and folds
File: harness/events.js:15-25, 185-195, 1280-1305, 1330-1346, harness/test/fixtures/core-golden.json:1-5
What: Add `landed` to the event-type docs and map it to `delivered` in `PHASE_BY_TYPE`. Add and export `DELIVERY_MARKER_TYPES` and `isDeliveryMarker`, and use them in the delivered-after-`deliver-started` fold and the stop-superseded fold. Regenerate `harness/test/fixtures/core-golden.json` so the core characterization test knows the `landed` type, and check the diff is additive only. Extend `harness/test/events.test.js` for phase mapping, both folds, `landed` before `deliver-started`, both markers present, and empty or non-array history.
Validate: AC#1, AC#2, AC#5, AC#6 — `node --test harness/test/events.test.js harness/test/core-characterization.test.js` passes, and the golden diff contains only added `landed` keys.

#### Task 1.2: Characterize the terminal rule
File: harness/test/transitions.test.js:1-40
What: Add cases proving that after `landed` only re-approval is accepted and every other event is refused, mirroring the existing `pr-opened` cases, with no change to `harness/transitions.js`.
Validate: AC#3 — `node --test harness/test/transitions.test.js` passes; `git diff --stat` shows `harness/transitions.js` unchanged.

### Wave 2 — parallel
Depends on: Wave 1 complete

#### Task 2.1: branch-commits and cycle-metrics
File: harness/branch-commits.js:45-65, harness/cycle-metrics.js:18-26, 78-88
What: Replace each literal `pr-opened` comparison with `isDeliveryMarker`, and extend `harness/test/branch-commits.test.js` and `harness/test/cycle-metrics.test.js` with a `landed` twin of every existing `pr-opened` case plus the both-markers and missing-marker edge cases.
Validate: AC#4, AC#5, AC#6 — both test files pass, the `landed` twin results equal the `pr-opened` results, and every pre-existing case passes unchanged.

#### Task 2.2: delivery-metrics and human-corrections
File: harness/delivery-metrics.js:18-26, harness/human-corrections.js:22-36, 100-110
What: Same replacement, and extend `harness/test/delivery-metrics.test.js` and `harness/test/human-corrections.test.js` with `landed` twins and the same edge cases.
Validate: AC#4, AC#5, AC#6 — both test files pass, the `landed` twin results equal the `pr-opened` results, and every pre-existing case passes unchanged.

#### Task 2.3: Document the event type
File: docs/harness-state-store.md:40-70, 120-126
What: Add `landed` to the event-type list and the phase table (phase `delivered`), noting it is emitted only when `settings.land` is on.
Validate: AC#7 — `grep -n landed docs/harness-state-store.md` shows the entries.

Verify: exec bash scripts/verify-all.sh

## Tests to Write
- [ ] `landed` phase mapping, both folds, ordering and empty/non-array edge cases — harness/test/events.test.js
- [ ] only re-approval allowed after `landed` — harness/test/transitions.test.js
- [ ] `landed` twins of every `pr-opened` case, plus both-markers and no-marker cases — harness/test/branch-commits.test.js
- [ ] `landed` twins of every `pr-opened` case, plus both-markers and no-marker cases — harness/test/cycle-metrics.test.js
- [ ] `landed` twins of every `pr-opened` case, plus both-markers and no-marker cases — harness/test/delivery-metrics.test.js
- [ ] `landed` twins of every `pr-opened` case, plus both-markers and no-marker cases — harness/test/human-corrections.test.js

## Non-Goals
- Emitting `landed` or changing the deliver spine, the CLI or the finish port
- Changing `transitions.js`, gates, the events writer or any append-only check
- A new phase name; `landed` reuses `delivered`
- Updating insights or digest output formats beyond what the shared predicate changes

## Out-of-Scope Dependencies
None. This plan is independent of `rad-land-core` and can deliver before or after it; `rad-land-wiring` depends on both.

## Risks
- A consumer that keys on `pr-opened` and is missed here would silently drop landed features from its numbers once wiring ships. Mitigation: the grep for `pr-opened` shows only the four read-side modules plus spine, cli, deliver-finish and record-pr, and the last four belong to the wiring plan.
- `harness/events.js` is the fold surface; a mistake there affects every gate. Mitigation: the edit is limited to a mapping entry, one predicate and the two existing comparisons, and all existing events tests must pass unchanged.
