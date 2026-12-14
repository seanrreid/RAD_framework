# RAD v3 M5b: rad-run land
Size: normal   # computed: Scope uses a wildcard (v3/src/**)

Intent: The maintainer wants a delivered run to reach main in one deliberate step, and nothing else to. PRD R39:
the human runs `rad-run land`, the run's work goes onto main as exactly one commit whose message carries the
delivery evidence (M5a), it is pushed, and the run leaves the review queue. This is the only step in v3 that
touches credentials or the remote, so it is deliberately plain: it never rebases, never resolves a conflict, never
retries a push, never runs a hook or any repository code, and when anything is not exactly as expected it refuses
and leaves everything as it found it. "Good" = a landed run is one reviewable commit on main and on the remote with
its evidence in the message; every refusal changes nothing, in the repository, on the remote and in the event log;
and a failed push can simply be re-run.

Non-goals:
- Running the repository's CI lints before pushing (PRD Q19). Decided: no. They are repository code, which landing
  must never run (R14); CI now runs on every push to main and `git revert` undoes a bad landing. Recorded in the
  PRD after this milestone lands.
- Rebasing, merging main into the run, resolving conflicts, or retrying a push. The human re-runs.
- Landing on a branch other than `main`, or to a remote other than `origin`.
- Cleaning up the run's workspace, branch or transcripts after landing (a separate milestone).
- The `/rad` command and drafting (M5c). Any edit to harness/, scripts/, .rad/ or .claude/.

Scope: v3/src/**, v3/bin/rad-run
Deletes: none
Frozen: v3/test/**
Budget: default
Assumptions:
- Module names, function signatures and JSON shapes are fixed by the frozen tests in v3/test/, which are the
  contract; the Rules describe behaviour, the tests pin the names.
- Tests use a real git repository whose `origin` is a local bare repository, and runs created by appending events
  and building the run workspace directly, plus one real run through `rad-run run` with the fake `claude`.
- The run's base is the `snapshot` commit of its `run-start` event; its delivered work is the `head` of its
  `run-end` event, a commit on `rad/<runId>` in the run workspace (M4a, M4c-1).
- The command reads only the `runsRoot` key of the runner config (a small loader like M4c-2's), so it does not need
  Claude installed. It runs in the maintainer's own repository, with the maintainer's own git identity and
  credentials: the process environment is passed to git unchanged.
- The commit subject is the spec's first heading line without its `# `, read from the spec at the snapshot.
- `rad land` is a human's command: it refuses to run inside a model session, recognised by `RAD_RUN_DIR` in the
  environment, which the runner sets for sessions and for nothing else.
Credentials: none

## Rules   (what must be true, never how)
Eligibility
R1.  WHEN `v3/bin/rad-run land --spec <path> --run <id> [--config <file>]` runs THE command SHALL land the run only
     if the run is open (M4c-2 R3: delivered, not landed, not discarded) and every precondition below holds. IF
     the run has no `run-end` in the spec's log THEN it SHALL refuse `no-run`; IF it is not open THEN it SHALL
     refuse `not-open`.
R2.  THE command SHALL refuse `inside-session` when `RAD_RUN_DIR` is set in its environment.
R3.  THE command SHALL refuse unless the repository has `main` checked out (`not-on-main`), has no changes to tracked
     files, staged or not (`dirty`; untracked files are ignored), and has a remote named `origin` (`no-remote`).
R4.  THE command SHALL refuse `no-workspace` when the run's workspace is missing, `head-moved` when the run branch
     tip in it is not the `head` recorded in the run's `run-end` event, and `no-evidence` when the run's
     `evidence.md` is missing or empty.
Base
R5.  THE command SHALL land only when main's tip is the run's snapshot commit, or a descendant of it that changed
     none of the paths the run changed; otherwise it SHALL refuse `main-moved`. IF the run changed nothing (its
     head's tree is its snapshot's tree) THEN it SHALL refuse `empty`. It SHALL NOT rebase, merge or resolve anything.
The commit
R6.  A landing SHALL add exactly one commit, whose only parent is main's tip, whose tree is main's tip tree with the
     run's changes applied, whose subject is the spec title (the spec's path when it has no heading), and whose message after one blank line is the content
     of the run's `evidence.md` unchanged. Its author and committer SHALL be the repository's configured git
     identity, not the runner's. IF no identity is configured THEN it SHALL fail with nothing changed.
Push and record
R7.  THE command SHALL push the new commit to `origin` `main` without force, exactly once, and only after the commit
     exists. IF the push is rejected or fails THEN it SHALL refuse `push-failed` naming git's message, leave local
     `main`, the working tree and the event log exactly as they were, and not try again.
R8.  AFTER a successful push THE command SHALL move local `main` and the working tree to the new commit, append a
     `landed` event (run id, spec, the commit) and print it. The run then no longer counts toward the review queue.
R9.  THE command SHALL NOT run any hook or any other code from the repository, in either repository or in the run
     workspace; it SHALL touch the run workspace only to read objects from it.
R10. EVERY refusal SHALL exit 1 and every unexpected failure (including an unreadable log or config, or a failure
     after the push has succeeded) SHALL exit 2 with a message that says what did and did not happen. Success
     exits 0. A refusal SHALL append nothing and change no ref, file or remote.

## Edge cases   (input -> expected, each tied to a rule)
E1.  {happy} main is at the snapshot: land adds one commit on local main and on origin main, parent = the old tip,
     tree = the run head's tree, exit 0, one `landed` event, the run leaves `queue`                          (R6, R7, R8)
E2.  the commit message is the spec title, a blank line, then `evidence.md` byte for byte, including an evidence
     whose own text contains `---`, backtick fences and a line starting with `#`                              (R6)
E3.  the commit's author and committer are the repository's configured identity, not `rad`                    (R6)
E4.  {missing} no `run-end` for the run id -> `no-run`; a stopped run (blocked, retries-exhausted), a discarded run
     and an already landed run (second `land`) -> `not-open`; each leaves refs, remote and log unchanged     (R1, R10)
E5.  `RAD_RUN_DIR` set -> `inside-session`, nothing changed                                                   (R2)
E6.  another branch checked out -> `not-on-main`; a modified or staged tracked file -> `dirty`; an untracked file
     alone does not block landing; no `origin` -> `no-remote`                                                 (R3)
E7.  workspace directory missing -> `no-workspace`; run branch advanced past the recorded head -> `head-moved`;
     evidence missing -> `no-evidence`                                                                        (R4)
E8.  main has moved on by a commit touching other paths -> lands; the result keeps main's new file and the run's
     changes, and is still one new commit with one parent                                                     (R5, R6)
E9.  main has moved on by a commit touching a path the run changed -> `main-moved`, nothing changed; also when main
     has moved sideways to a commit that is not a descendant of the snapshot                                  (R5)
E10. a run whose head has the same tree as its snapshot -> `empty`, nothing changed                              (R5)
E11. {non-array} no git identity configured -> exit 2, nothing changed, no commit reachable from any ref     (R6)
E12. origin has moved on (non-fast-forward) -> `push-failed`, local main and tree unchanged, no `landed` event;
     after the human brings main up to date and re-runs, the land succeeds                                    (R7)
E13. origin rejects the push (a pre-receive hook that refuses) -> `push-failed` with the message, exactly one push
     attempt, state unchanged                                                                                 (R7)
E14. hooks that would write a marker file (pre-push, post-merge, post-commit, reference-transaction, pre-commit)
     are installed in the repository: none runs during a successful land; a hook in the run workspace does not
     run either                                                                                               (R9)
E15. a damaged event log, or a `--config` without a readable `runsRoot` -> exit 2, nothing changed          (R10)
E16. one real run delivered through `rad-run run` with the fake `claude`, then `rad-run land`: main gains one
     commit whose body is that run's `evidence.md`, origin has it, `rad-run queue` is empty                  (R1, R6, R8)
E17. two open runs of different specs: landing one leaves the other open                                      (R8)
E18. the command is a CLI command: `--run` and `--spec` are required (usage error, exit 2); a refusal prints its
     `reason`, a success prints the `landed` event                                                            (R10)
E19. {empty} evidence file present but empty -> `no-evidence`                                                 (R4)
E20. {missing} a spec with no heading -> the subject is the spec's path                                      (R6)
N/A {zero}: nothing here takes a number.

## Checks   (frozen at the run snapshot; the model may add tests, never edit or delete Frozen files)
Test titles carry rule/edge tags, e.g. `test('[R5][E9] main touching a changed path is refused', ...)`.
C1  [R1,R2,R3,R4,E4,E5,E6,E7,E19]: node --test --test-name-pattern='\[R1\]|\[R2\]|\[R3\]|\[R4\]' v3/test/
C2  [R5,E8,E9,E10]: node --test --test-name-pattern='\[R5\]' v3/test/
C3  [R6,E1,E2,E3,E11,E20]: node --test --test-name-pattern='\[R6\]' v3/test/
C4  [R7,E12,E13]: node --test --test-name-pattern='\[R7\]' v3/test/
C5  [R8,R9,E14,E17]: node --test --test-name-pattern='\[R8\]|\[R9\]' v3/test/
C6  [R10,E15,E16,E18]: node --test --test-name-pattern='\[R10\]' v3/test/

## Done
All checks pass. Scope clean. No frozen file modified. This spec lints clean under v3's own lint. The M2 gate
passes on this delivery within the review budget. In a scratch repository with a local bare `origin`, one real run
delivered through `rad-run run` lands with `rad-run land`: main and origin each gain exactly one commit whose
message is the spec title and that run's `evidence.md`, and `rad-run queue` is empty afterwards.
