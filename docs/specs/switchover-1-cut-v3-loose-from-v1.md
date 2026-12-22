# Switchover 1 of 3: cut v3 loose from v1
Intent: RAD v1 (harness/, scripts/, its agents, commands and records) is about to be deleted. Before that, v3 must own everything it still borrows from v1, so that deleting v1 breaks nothing. Good means the review-minutes tool lives in v3 and ships with the installer, and v3's own source is a protected path, so a spec that edits RAD itself is always `normal` size. Slice 2 deletes v1's code; slice 3 deletes its records and updates the docs.
Non-goals:
- This will not delete or edit anything under harness/, scripts/, .agents/ or .github/.
- This will not remove harness/ or scripts/ from the protected paths; slice 2 does that together with the deletion.
- This will not change how review minutes are calculated or reported.
- This will not rename v3/.
Scope: v3/src/review-minutes.js, v3/bin/rad-review-minutes, v3/src/paths.js, v3/src/lint-static.js, docs/rad-v3-install.md, docs/rad-v3-prd.md
Deletes: none
Frozen: v3/test/review-minutes.test.js, v3/test/protected-v3.test.js, v3/test/static.test.js, v3/test/radskill.test.js
Budget: default
Assumptions:
- v3/src/review-minutes.js is a port of harness/review-minutes.js with the same exported functions (buildEntry, readLedger, mean, median, buildReport, formatReport, MIN_PER_ARM). The harness copy stays until slice 2 deletes it.
- The ledger moves from .agents/review-minutes.jsonl to .rad/review-minutes.jsonl, relative to the current directory, because slice 3 deletes the .agents records. No ledger exists yet, so nothing is migrated. RAD_REVIEW_MINUTES_FILE still overrides it.
- v3/bin/rad-review-minutes is a small executable (mode 755) like the other files in v3/bin, so the installer ships it without changes.
- The usage text names rad-review-minutes, not review-minutes.js.
- `v3/` is protected only at the repository root. A target repository with its own top-level v3/ directory gets `normal` size for it, which costs an approval and nothing else.
- The frozen edits to static.test.js remove the two drift tests against scripts/lib/plan-paths.sh and move its small-scope fixtures out of v3/. The frozen edit to radskill.test.js compares the skill copies with their source directly instead of running harness/cli.js.
- The comments in v3/src/paths.js and v3/src/lint-static.js that call their patterns drift-tested copies of scripts/lib/plan-paths.sh are out of date after this change and are reworded; the high-risk pattern itself does not change.
- docs/rad-v3-install.md gains a short entry on logging and reporting review minutes with .rad/v3/bin/rad-review-minutes. docs/rad-v3-prd.md names the top-level v3/ among the protected paths where it describes them, and changes nothing else.
Credentials: none

## Rules
R1.  WHEN `rad-review-minutes log` is given a ref, an arm (rad or unmanaged) and minutes, THE tool SHALL append one row to the ledger, by default .rad/review-minutes.jsonl under the current directory.
R2.  WHEN `rad-review-minutes report` runs, THE tool SHALL print each arm's statistics and compare the medians only when both arms have at least five rows.
R3.  IF the input is invalid THEN THE tool SHALL exit 2 with the reason and write nothing.
R4.  THE spec lint SHALL treat every path under the top-level v3/ directory as protected, so a spec whose Scope touches it is `normal` size.

## Edge cases
E1.  {empty} an empty or absent ledger -> report exits 0, both arms n=0, no comparison   (R2)
E2.  {missing} log without --ref, or with an unknown arm -> exit 2, nothing written   (R3)
E3.  {zero} zero, negative or non-numeric minutes -> exit 2, nothing written   (R3)
E4.  {non-array} a ledger row that is not a JSON object -> skipped, named on stderr by file and line, report still exits 0   (R2)
E5.  {missing} a path that only contains v3 deeper down (docs/v3/x.md) or as a prefix (v3x/a.js) -> not protected   (R4)

## Checks
C1  [R1]: node --test --test-name-pattern="\[R1\]" v3/test/review-minutes.test.js
C2  [R2,E1,E4]: node --test --test-name-pattern="\[R2\]" v3/test/review-minutes.test.js
C3  [R3,E2,E3]: node --test --test-name-pattern="\[R3\]" v3/test/review-minutes.test.js
C4  [R4,E5]: node --test --test-name-pattern="\[R4\]" v3/test/protected-v3.test.js

## Done
All checks pass, the whole of v3/test/ passes, and nothing under v3/ reads or runs a file from harness/ or scripts/.
