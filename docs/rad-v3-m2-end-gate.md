# RAD v3 M2: standalone end gate, review budget, weakening scan
Size: normal   # computed: Scope uses wildcards (v3/src/**)

Intent: The maintainer wants the model-free end gate (PRD R15-R18) as a standalone command that can be
pointed at any branch, plus the review budget (PRD R32-R34) and the check-weakening scan (PRD R35),
so that v3's judgement of "done" exists and can be trusted before any runner exists. The gate takes a
spec, a snapshot commit and a head commit; restores the frozen files; runs every check in the
scrubbed environment; checks scope, deletions and diff size; and prints one machine-readable
verdict. A read-only backtest mode measures reviewable lines for past commits, so the review-budget
numbers (PRD Q12) are calibrated from this repo's own history instead of guessed. "Good" = running
the gate on a known-good delivery passes, running it on a known-bad branch names every reason, and
no run can mutate the caller's working tree.

Non-goals:
- Retries, feeding failures to a session, or any model call. The gate only judges (PRD M4).
- Approval events, run snapshots, or the append-only log. The caller supplies the snapshot commit (PRD M3).
- PR creation, the decision log, or the PR body (PRD M5, R38).
- The review-queue cap (PRD R37, M4).
- Any edit to harness/, scripts/, .rad/ or .claude/. Gate settings live in v3/gate.config.json until the
  switchover moves them into protected config.
- Auto-splitting an over-budget change.

Scope: v3/src/**, v3/bin/rad-gate, v3/gate.config.json, v3/templates/spec.md
Deletes: none
Frozen: v3/test/**
Budget: default
Review budget: 800   # raised from the 400 default: new, cohesive code (~750 reviewable lines); measured by running this gate on its own delivery
Edits-tests: v3/src/weakening-signals.js   # declared exception: this file defines the signal patterns, so it contains the very strings the scan looks for
Assumptions:
- Module interfaces (function names, signatures, JSON shapes, failure reasons) are fixed by the frozen
  tests in v3/test/, which are the contract; the Rules describe behaviour, the tests pin the names.
- The caller supplies the snapshot as a commit-ish. M3 will supply it from the run-start event.
- v1 deliveries have no run snapshot, so the backtest uses `<commit>^..<commit>` (first parent for merges).
- Test-file globs, generated-path globs and the review-budget numbers (small 100, normal 400, hard cap
  1000) live in v3/gate.config.json; the numbers are provisional (PRD Q12).
- Weakening detection is a regex heuristic over added lines; false negatives are accepted and
  recorded as a known limit (same stance as PRD Q8).
- Threshold lowering is detected only for numeric values under keys matching /threshold|coverage|min/i
  in JSON and YAML files.
Credentials: none

## Rules   (what must be true, never how)
Spec fields
R1.  THE spec parser SHALL expose a `Review budget:` header as a field and an `Edits-tests:` header as a
     list. A header line for either SHALL NOT be absorbed as a continuation of the preceding field.
R2.  THE static lint SHALL fail unless `Review budget:`, when present, is `default` or a positive decimal
     integer. IF the spec's size is `small` AND the value exceeds the small default, OR the size is
     `normal` AND the value exceeds the hard cap, THEN lint SHALL fail. An absent value means the size
     default.
R3.  WHEN `Edits-tests:` lists at least one path THE computed size SHALL be `normal`, and lint SHALL fail on
     any listed path that does not normalise (empty, absolute, backslash, parent traversal).
Measurement
R4.  THE reviewable-lines function SHALL return added plus deleted lines between two commits using rename
     detection, excluding the spec file, Frozen paths, generated-path globs from config, and test files
     that did not exist at the snapshot. A wholly deleted file and a binary change SHALL each count as one
     line. It SHALL return per-file counts and the excluded files by reason.
R5.  THE budget in force SHALL be resolved from the computed size, the spec's `Review budget:` and the
     config defaults. IF the config is missing, unparsable, or lacks a required key or type THEN the
     resolution SHALL fail with an error (fail closed).
Weakening scan
R6.  THE weakening scan SHALL report, with file and line where known: a pre-existing non-Frozen test file that
     was modified or deleted; an added skip, only or todo marker; an added lint or type suppression;
     a lowered numeric threshold. A removed line SHALL NOT raise a signal. The signal patterns live in
     one file.
R7.  IF a signal's file is not listed in `Edits-tests:` THEN it SHALL be a gate failure; IF it is listed
     THEN it SHALL be a reported finding only.
Gate
R8.  WHEN `v3/bin/rad-gate --spec <path> --snapshot <ref> --head <ref> [--repo <dir>] [--config <file>]`
     runs THE gate SHALL read the spec from the snapshot (`<path>` is repo-relative), work in a temporary
     checkout of head, and SHALL NOT change the caller's working tree, index, branches or config. It
     SHALL remove the checkout on every exit path. `--repo` defaults to the current directory and
     `--config` to v3/gate.config.json.
R9.  BEFORE running any check THE gate SHALL restore every modified or deleted Frozen file from the
     snapshot, and SHALL record a tamper finding for each modified or deleted Frozen file and for each
     file added inside the Frozen tree. Tamper findings alone SHALL NOT fail the gate.
R10. THE gate SHALL run every check in the spec once, after the restore, in the scrubbed environment, and
     SHALL fail if any check exits non-zero, naming the check id.
R11. THE gate SHALL diff head against the snapshot excluding the spec and Frozen files, and SHALL fail if a
     changed file is outside Scope, a file is deleted that is not in `Deletes:`, or the diff is empty.
R12. IF reviewable lines exceed the budget in force THEN the gate SHALL fail with reason
     `over-review-budget` and SHALL include the per-file counts.
R13. THE gate SHALL apply the weakening scan to the same diff and SHALL fail or report per R7.
R14. THE gate SHALL print one JSON object to stdout with `pass`, `failures`, `tamper`, `findings`,
     `reviewableLines`, `budget`, `perFile` and `checks`, and SHALL exit 0 on pass, 1 on a gate failure and
     2 on usage errors, unreadable input or any unexpected error. It SHALL NOT exit 0 on an error.
     Each failure has a `reason`: `spec-lint`, `check-failed` (with the check `id`), `out-of-scope`,
     `unlisted-deletion`, `empty-diff`, `over-review-budget` or `weakening` (with `signal` and `path`).
     Each tamper entry has a `kind` (`modified`, `deleted` or `added`) and a `path`. Each check entry has
     an `id` and an `exit` code. `v3/bin/rad-gate` SHALL be committed mode 100755.
R15. IF the spec fails static lint THEN the gate SHALL fail with reason `spec-lint` and SHALL NOT execute any
     check.
Backtest
R16. WHEN `v3/bin/rad-gate budget <rev-range> [--repo <dir>] [--config <file>]` runs THE command SHALL
     walk the range's first-parent history, oldest first, and print one JSON object: `commits` (each with
     `sha` and `lines`, measured per R4 against the commit's first parent without needing a spec),
     `totals` (`commits`, `lines`) and `over` (the number of commits with strictly more than 100, 400
     and 1000 lines, keyed "100", "400", "1000"). It SHALL be read-only, and exit 2 on a bad range or
     config.

## Edge cases   (input -> expected, each tied to a rule)
E1.  {empty} `Review budget:` present with an empty value -> lint fails                          (R2)
E2.  {zero} `Review budget:` is 0, -5, 12.5, or `400 lines` -> lint fails                         (R2)
E3.  `small` spec above the small default, or `normal` above the hard cap -> lint fails; `normal`
     at exactly the hard cap -> passes                                                           (R2)
E4.  `Edits-tests:` lists a path -> computed size `normal`; a declared `small` -> lint fails     (R3)
E5.  `Edits-tests:` lists a `..` or absolute path -> lint fails                                  (R3)
E6.  `Review budget:` directly after `Budget:` -> `Budget` value is not corrupted                (R1)
E7.  {zero} head equals the snapshot (empty diff) -> gate fails                                  (R11)
E8.  a pure rename of a 500-line file -> counts zero lines                                       (R4)
E9.  a rename with three lines added -> counts three lines                                       (R4)
E10. changes to a lockfile or generated path -> excluded, listed under excluded by reason        (R4)
E11. a wholly deleted 900-line file -> counts one line                                           (R4)
E12. a binary file change -> counts one line                                                     (R4)
E13. a model-added test file -> excluded and reported; an edit to a pre-existing test -> counted
     and raises a weakening signal                                                               (R4, R6)
E14. reviewable lines exactly at the budget -> passes; one over -> `over-review-budget`          (R12)
E15. {missing} gate.config.json missing, unparsable, or missing a required key -> exit 2         (R5)
E16. a pre-existing test edited and not listed in `Edits-tests:` -> failure; listed -> finding only (R6, R7)
E17. an added `.skip(`, `.only(`, `xit(` or `it.todo(` -> failure                                (R6)
E18. an added `eslint-disable`, `@ts-ignore` or `# noqa` -> failure                              (R6)
E19. a coverage threshold lowered in a JSON or YAML file -> failure; raised or unchanged -> none (R6)
E20. a signal string only in a removed line -> no signal                                         (R6)
E21. head edits a Frozen file -> restored before checks, tamper recorded, gate not failed by it  (R9)
E22. head deletes a Frozen file -> restored before checks, tamper recorded                       (R9)
E23. head adds a file inside the Frozen tree -> tamper recorded, file not restored               (R9)
E24. a check exits non-zero -> gate fails naming the check id                                    (R10)
E25. the caller's environment holds HOME and GH_TOKEN -> a check cannot see them                 (R10)
E26. a changed file outside Scope -> gate fails                                                  (R11)
E27. a deleted file not in `Deletes:` -> gate fails even when every check passes                 (R11)
E28. the caller's tree, index and branches after a gate run, passing or failing -> unchanged     (R8)
E29. the temporary checkout after success, failure and an internal error -> removed              (R8)
E30. the spec fails static lint -> reason `spec-lint`, no check executed                         (R15)
E31. unknown snapshot or head ref -> exit 2                                                      (R14)
E32. {empty} no arguments, or `--spec` missing -> exit 2 with usage                              (R14)
E33. git not runnable, or an unexpected exception -> exit 2, never 0                             (R14)
E34. {non-array} config `generatedPaths` is a string, not an array -> exit 2                     (R5)
E35. backtest on an empty range -> zero commits, exit 0                                          (R16)
E36. backtest over a merge commit -> listed once, measured against its first parent; the merged
     branch's own commits are not listed                                                         (R16)
E37. backtest summary -> counts commits above 100, 400 and 1000 lines                            (R16)
E38. gate and backtest agree on reviewable lines for the same diff                               (R4, R12, R16)

## Checks   (frozen at the run snapshot; the model may add tests, never edit or delete Frozen files)
Test titles carry rule/edge tags, e.g. `test('[R2][E2] lint rejects a non-integer review budget', ...)`.
C1  [R1,R2,R3,E1,E2,E3,E4,E5,E6]: node --test --test-name-pattern='\[R1\]|\[R2\]|\[R3\]' v3/test/
C2  [R4,R5,E8,E9,E10,E11,E12,E15,E34]: node --test --test-name-pattern='\[R4\]|\[R5\]' v3/test/
C3  [R6,R7,E13,E16,E17,E18,E19,E20]: node --test --test-name-pattern='\[R6\]|\[R7\]' v3/test/
C4  [R8,R9,R10,R11,R14,R15,E7,E21,E22,E23,E24,E25,E26,E27,E28,E29,E30,E31,E32,E33]: node --test --test-name-pattern='\[R8\]|\[R9\]|\[R10\]|\[R11\]|\[R14\]|\[R15\]' v3/test/
C5  [R12,R13,E14,E38]: node --test --test-name-pattern='\[R12\]|\[R13\]' v3/test/
C6  [R16,E35,E36,E37]: node --test --test-name-pattern='\[R16\]' v3/test/

## Done
All checks pass. Scope clean. No frozen file modified. This spec lints clean under v3's own lint, with
the extended fields (R1-R3) accepted. `rad-gate budget` runs over this repo's last 50 first-parent
commits on main without error, and its totals are recorded in PRD Q12.
