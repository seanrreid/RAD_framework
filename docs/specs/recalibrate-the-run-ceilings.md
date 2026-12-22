# Recalibrate the run ceilings from the first real runs
Intent: The run ceilings are starter values taken from v1's history (PRD Q5). v3 now has its own numbers, so the shipped ceilings should follow them. A ceiling is a runaway detector at about three times the worst run observed in its size class, not a budget to spend. Good means the shipped config carries the new numbers, PRD R13 states the same numbers, and PRD Q5 and Q12 record what was measured and what was decided.
Non-goals:
- This will not change the draft ceiling ($2 / 15 min), the retry count or the queue cap.
- This will not change the review budgets (small 100, normal 400, hard cap 1000) in v3/gate.config.json.
- This will not change any code under v3/src or the values test fixtures use.
Scope: v3/run.config.json, docs/rad-v3-prd.md
Deletes: none
Frozen: v3/test/shipped-ceilings.test.js
Budget: default
Edits-tests: v3/run.config.json
Assumptions:
- New ceilings: small $1 / 15 min, normal $3 / 45 min, hard cap $10 / 90 min.
- Measurements, runs from 2026-12-14 to 2026-12-21, for the Q5 text: the dearest delivered small run cost $0.09 and the longest session took 4.2 min; the dearest normal session cost $0.25 and the longest took 8.6 min. The largest delivery was 240 reviewable lines. 15 drafts cost $0.06 to $0.59 (median $0.22) and took 0.3 to 3.0 min.
- Normal is set above three times the worst cost ($0.75) because no delivery has yet come near the 400-line budget. Q5 says to revisit after the first deliveries over 240 lines.
- Sessions that ended blocked report no cost, so they are missing from the cost figures. Q5 says so.
- Q12 keeps its numbers: delivered line counts show what the model wrote, not how long a human needs to read it. The missing input is still minutes per hundred lines, from the review-minutes trial.
- PRD R13 keeps its sentence structure; only its numbers change. The older text of Q5 and Q12 stays as history, with the new entry added to it.
Credentials: none

## Rules
R1.  THE shipped run config SHALL set the ceilings to small $1 / 15 min, normal $3 / 45 min and hard cap $10 / 90 min.
R2.  THE PRD's R13 SHALL state the same three ceilings as the shipped run config.
R3.  THE PRD SHALL record the recalibration: Q5 with an entry starting `RECALIBRATED (2026-12-22)` and Q12 with an entry starting `KEPT (2026-12-22)`.

## Edge cases
E1.  {missing} Q5 has the dated entry but Q12 does not -> the check fails   (R3)
N/A {empty}: the change takes no input; it edits two files that both have content.
N/A {zero}: the config loader already rejects a zero ceiling, and an existing test covers it.
N/A {non-array}: no value involved is a list.

## Checks
C1  [R1]: node --test --test-name-pattern="\[R1\]" v3/test/shipped-ceilings.test.js
C2  [R2]: node --test --test-name-pattern="\[R2\]" v3/test/shipped-ceilings.test.js
C3  [R3,E1]: node --test --test-name-pattern="\[R3\]" v3/test/shipped-ceilings.test.js

## Done
All checks pass, and the existing v3/test/runconfig.test.js, v3/test/draft.test.js and v3/test/measure.test.js still pass.
