# RAD v3 M3: approval, run snapshot, fingerprint, append-only event log
Size: normal   # computed: Scope uses a wildcard (v3/src/**)

Intent: The maintainer wants the approval and run-start half of RAD v3 (PRD R7-R9, R21, R27, R28) as a
standalone command, so that "approved" and "this is the baseline" are facts in a tamper-evident log
instead of conventions. A spec is fingerprinted from what a commit contains; approving records that
fingerprint; starting a run refuses unless the spec lints in both stages and, for `normal` size, an
approval matches the current fingerprint exactly; a successful start records the run snapshot that the
M2 gate and the later runner use as their baseline. Nothing launches a model yet (PRD M4). "Good" =
approve then start works; any change to the spec or a Frozen file after approval makes start refuse
with a distinct reason; a damaged log is detected, never trusted; and no command alters the working tree.

Non-goals:
- Launching a session, creating the run branch, retries, the meter or ceilings (PRD M4).
- The adapter and model fields of the run-start event and the refusal when the model is unknown (PRD R23, M4).
  The event shape allows extra fields; M4 adds them.
- Gate-result and landed events, the review-queue count, and wiring `rad-gate` to read a run (M4, M5).
- Any edit to harness/, scripts/, .rad/ or .claude/. v1's events and approval stay as they are until switchover.
- Cross-machine sync of the log. It is local to the repository clone (single maintainer, PRD Non-goals).

Scope: v3/src/**, v3/bin/rad-run
Deletes: none
Frozen: v3/test/**
Budget: default
Review budget: 500   # raised from the 400 default: fingerprint, log, and two commands are cohesive and share one test surface
Assumptions:
- Module names, function signatures and JSON shapes are fixed by the frozen tests in v3/test/, which are
  the contract; the Rules describe behaviour, the tests pin the names.
- The fingerprint covers Scope, Deletes, Frozen, Budget, Review budget, Edits-tests, Credentials, Rules,
  Edge cases and Checks, plus the Frozen files. This adds Deletes and Credentials to the list in PRD R7 and
  R28, because R5 and R14 already treat deletions and credential exceptions as approved content.
  Intent, Non-goals, Assumptions and Size are not fingerprinted (the human reads them; Size is computed).
- Frozen files are identified by path and git blob id at the commit, which is a content hash.
- The log lives in the git common directory (outside the working tree, so no branch carries it and the
  gate never diffs it), one file per spec path. It is not pushed. Removing trailing events cannot be
  detected by the chain alone; that is a known limit, accepted for a single local maintainer.
- `by` on an approval is the local git `user.name`, or `unknown`.
- A `small` spec needs no approval but still gets a run-start event, so the snapshot exists for both sizes.
Credentials: none

## Rules   (what must be true, never how)
Fingerprint
R1.  THE fingerprint of a spec at a commit SHALL be a SHA-256 hex digest over a canonical form of: Scope,
     Deletes, Frozen, Budget, Review budget, Edits-tests, Credentials, every rule, every edge case,
     every check with its Baseline mark, and each file tracked at that commit that matches Frozen (path
     plus blob id). It SHALL be computed from the committed tree, never from the working tree.
R2.  THE fingerprint SHALL NOT change under edits to Intent, Non-goals, Assumptions, Size, comments,
     whitespace, line positions, or the order of entries inside a list field or of rules, edge cases
     and checks. It SHALL change when any included field changes, when a rule, edge case or check is
     added, removed, renamed or reworded, and when a Frozen file is added, removed or edited.
Event log
R3.  THE event log for a spec SHALL be an append-only JSONL file under the repository's git common
     directory, one file per spec path. Each event SHALL carry `seq` (contiguous from 1), `type`, `at`
     (ISO time) and `prev` (the SHA-256 of the previous line; 64 zeros for the first). The writer SHALL
     only append and SHALL never rewrite or truncate the file.
R4.  THE log reader SHALL fail closed. A line that is not a JSON object, a `seq` that is not contiguous, a
     `prev` that does not match, or a `type` outside `approved` and `run-start` SHALL make reading fail,
     naming the line. WHEN the log cannot be read THE commands SHALL exit 2 and SHALL NOT append.
R5.  Appends SHALL be serialised by a lock file created exclusively. IF the lock already exists THEN the
     append SHALL fail with nothing written; it SHALL NOT wait, break the lock, or retry.
Approval
R6.  WHEN `v3/bin/rad-run approve --spec <path> [--ref <ref>]` runs THE command SHALL resolve the ref
     (default HEAD) to a commit, read the spec from that commit, and refuse unless static lint passes.
     On success it SHALL append an `approved` event with the spec path, the commit, the fingerprint, the
     computed size and `by`. IF an `approved` event with the same fingerprint already exists THEN it
     SHALL append nothing and succeed.
Run start
R7.  WHEN `v3/bin/rad-run start --spec <path> [--ref <ref>]` runs THE command SHALL refuse unless the spec
     passes static lint and then passes the executing lint stage (PRD R6) in a temporary checkout of the
     commit, whatever the size (PRD R27). It SHALL remove the checkout on every exit path.
R8.  WHEN the computed size is `normal` THE command SHALL refuse unless an `approved` event with a
     fingerprint equal to the current one exists: reason `not-approved` when the log holds no approval for
     the spec, `stale-approval` when it holds only approvals for other fingerprints (PRD R7, R9). WHEN the
     size is `small` it SHALL NOT require approval (PRD R8).
R9.  WHEN start succeeds THE command SHALL append one `run-start` event holding `runId`, the spec path, the
     snapshot commit (the resolved ref), the fingerprint and the size, and SHALL print the event as JSON
     (PRD R28). For `normal`, the fingerprint equals an approved one. It SHALL create no branch and
     launch nothing. THE module SHALL expose a function returning the latest `run-start` event for a spec,
     or null.
Commands
R10. THE `rad-run` command SHALL print one JSON object on stdout and exit 0 on success, 1 on a refusal
     (with a `reason`: `spec-lint`, `exec-lint`, `not-approved` or `stale-approval`) and 2 on usage errors,
     an unreadable log, an unknown ref, a missing spec, a held lock or any unexpected error. It SHALL NOT
     exit 0 on an error. `v3/bin/rad-run` SHALL be committed mode 100755.
R11. A refused or failed command SHALL append nothing and SHALL leave the caller's working tree, index and
     branches unchanged. A successful one SHALL change nothing but the log.

## Edge cases   (input -> expected, each tied to a rule)
E1.  {empty} an empty or whitespace-only spec, or `--spec` missing -> exit 2 with usage                (R10)
E2.  {missing} no log file yet -> the log reads as empty; a `normal` start refuses `not-approved`       (R4, R8)
E3.  {zero} Frozen matches no tracked file -> the fingerprint is still computed and stable              (R1)
E4.  {non-array} a log line that is valid JSON but an array or a string -> reading fails naming it      (R4)
E5.  editing Intent, Non-goals, Assumptions, a comment or whitespace -> fingerprint unchanged           (R2)
E6.  reordering rules, edge cases, checks, or entries of Scope or Frozen -> fingerprint unchanged       (R2)
E7.  rewording a rule, adding a check, or changing Scope, Deletes, Credentials, Budget, Review budget
     or Edits-tests -> fingerprint changes                                                              (R2)
E8.  editing, adding or deleting a Frozen file -> fingerprint changes                                    (R2)
E9.  an uncommitted edit to the spec or a Frozen file -> fingerprint equals the committed value         (R1)
E10. approve on a spec that fails static lint -> refused `spec-lint`, nothing appended                   (R6)
E11. approve twice on the same fingerprint -> one event                                                  (R6)
E12. approve, then change the spec or a Frozen file and commit, then start -> refused `stale-approval`   (R8)
E13. start on a `normal` spec never approved -> refused `not-approved`                                   (R8)
E14. approve, then start -> exit 0, one `run-start` event whose fingerprint equals the approval's        (R8, R9)
E15. start on a `small` spec with no approval -> succeeds, event recorded                                (R8, R9)
E16. start when static lint fails, even with an approval on file -> refused `spec-lint`                  (R7)
E17. start when a check already passes pre-change -> refused `exec-lint`, nothing appended               (R7)
E18. start leaves no temporary checkout behind, on success, refusal and error                            (R7)
E19. the log has a deleted, edited or reordered middle line -> reading fails; every command exits 2      (R4)
E20. the log's `prev` chain is broken by an edit to an earlier line -> reading fails naming the line     (R4)
E21. the lock file exists -> append fails, exit 2, log unchanged, lock left in place                      (R5)
E22. start twice on the same approval -> two `run-start` events with different `runId`s                  (R9)
E23. latest run-start for a spec with none -> null; with two -> the later one                            (R9)
E24. unknown ref, or the spec absent at that commit -> exit 2                                            (R10)
E25. git not runnable, or an unexpected exception -> exit 2, never 0                                     (R10)
E26. working tree, index and branches after any command, success or not -> unchanged                     (R11)

## Checks   (frozen at the run snapshot; the model may add tests, never edit or delete Frozen files)
Test titles carry rule/edge tags, e.g. `test('[R2][E5] editing Intent leaves the fingerprint unchanged', ...)`.
C1  [R1,R2,E3,E5,E6,E7,E8,E9]: node --test --test-name-pattern='\[R1\]|\[R2\]' v3/test/
C2  [R3,R4,R5,E2,E4,E19,E20,E21]: node --test --test-name-pattern='\[R3\]|\[R4\]|\[R5\]' v3/test/
C3  [R6,E10,E11]: node --test --test-name-pattern='\[R6\]' v3/test/
C4  [R7,R8,E12,E13,E16,E17,E18]: node --test --test-name-pattern='\[R7\]|\[R8\]' v3/test/
C5  [R9,E14,E15,E22,E23]: node --test --test-name-pattern='\[R9\]' v3/test/
C6  [R10,R11,E1,E24,E25,E26]: node --test --test-name-pattern='\[R10\]|\[R11\]' v3/test/

## Done
All checks pass. Scope clean. No frozen file modified. This spec lints clean under v3's own lint, and
`rad-run approve` then `rad-run start` succeed on this spec in this repository. The reviewable lines of
the delivery are within the review budget.
