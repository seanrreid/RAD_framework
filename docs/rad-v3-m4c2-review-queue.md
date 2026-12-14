# RAD v3 M4c-2: the review queue (cap, queue listing, discard)
Size: normal   # computed: Scope uses a wildcard (v3/src/**)

Intent: The maintainer wants the human kept as the one serial resource (PRD R37): the factory may deliver runs
faster than they can be reviewed, so it must refuse to start another run while too many delivered runs are still
waiting for review. A delivered run waits until it is landed (M5's `rad land`) or discarded. This milestone counts
those runs from the event logs, refuses `rad-run start` at the cap with the waiting runs named, lets the human see
the queue, and lets the human discard a run they will not land, which is the only way out until `rad land` exists.
"Good" = a full queue is a clear, named refusal that changes nothing; drafting and approval keep working while it
is full; the count is right across every spec in the repository; and if the count cannot be trusted the answer is
refusal, not a guess.

Non-goals:
- `rad land` and the evidence it carries (PRD R20's evidence half, R39; M5). This milestone defines the `landed`
  event type so the count can honour it; M5 writes it.
- `rad-gate --run`. No rule in the PRD needs it: the loop already calls the gate with the run's snapshot, and the
  standalone gate takes `--snapshot` and `--head`. Dropped from the build order rather than built without a use.
- Removing a discarded run's workspace, branch or transcripts. Discarding records a decision; cleaning up is separate.
- Queue ageing, per-user queues or priorities. One queue per repository.
- Any edit to harness/, scripts/, .rad/ or .claude/.

Scope: v3/src/**, v3/bin/rad-run, v3/run.config.json
Deletes: none
Frozen: v3/test/**
Budget: default
Assumptions:
- Module names, function signatures and JSON shapes are fixed by the frozen tests in v3/test/, which are the
  contract; the Rules describe behaviour, the tests pin the names.
- "Delivered" is the `run-end` event with result `delivered` (M4c-1). Tests create delivered, stopped and
  in-progress runs by appending events directly, and run the real loop once with the fake `claude`.
- The queue spans every spec in the repository: the logs are one file per spec in the git common directory, and
  the count reads all of them. A `.lock` file next to a log is not a log.
- `start` and `queue` read only the `queueCap` key of the runner config (a separate small loader), so they do not
  need Claude installed; the full loader (used by `launch` and `run`) also requires the key.
- The shipped cap is 2 (PRD R37); changing it is an edit to config and so a `normal` spec.
- `discard` names the run by id and the spec it belongs to; the reason is optional free text.
Credentials: none

## Rules   (what must be true, never how)
Config and events
R1.  THE runner config SHALL have `queueCap`, a positive integer. THE full config loader SHALL fail naming it when
     it is absent, zero, negative, fractional or not a number, and a loader that reads only that key SHALL do the
     same and SHALL NOT validate any other key. The shipped value SHALL be 2.
R2.  THE event log SHALL accept the types `landed` and `discarded`, each naming a run by its `runId`.
The queue
R3.  A run SHALL be open when a `run-end` event with result `delivered` names it and no `landed` or `discarded` event
     names it. THE open runs of a repository SHALL be read from every spec's log in the repository, listed oldest
     delivery first with the run id, the spec path, the head commit and the time it was delivered. IF any log cannot
     be read THEN the count SHALL fail (fail closed), whichever spec the unreadable log belongs to.
R4.  WHEN `v3/bin/rad-run queue [--config <file>]` runs THE command SHALL print the cap and the open runs as one
     JSON object and exit 0, and SHALL exit 2 when the cap cannot be read or a log cannot be read.
R5.  WHEN `v3/bin/rad-run start` runs [with an optional `--config <file>`] AND the number of open runs is at or above
     the cap THEN it SHALL refuse with reason `queue-full`, naming every open run, append nothing and create
     nothing, and exit 1. IF the count cannot be determined THEN it SHALL exit 2 and append nothing. Below the cap
     it SHALL behave as before. `rad-run approve` SHALL be unaffected by the queue.
R6.  WHEN `v3/bin/rad-run discard --spec <path> --run <id> [--reason <text>]` runs THE command SHALL append a
     `discarded` event for the run when the run is open, print it and exit 0. IF the run has no `run-end` in the
     spec's log THEN it SHALL refuse `no-run`; IF it is not open (stopped, in progress, already landed or already
     discarded) THEN it SHALL refuse `not-open`; either way it SHALL append nothing and exit 1. It SHALL NOT touch
     the run's workspace or branch.
R7.  A run that stops without being delivered (`blocked`, `timeout`, `retries-exhausted`, any other result) and a run
     still in progress SHALL NOT count toward the cap.

## Edge cases   (input -> expected, each tied to a rule)
E1.  {empty} a repository with no event logs -> the queue is empty, exit 0, `start` is not refused               (R3, R4, R5)
E2.  {missing} `discard` for a run id that has no `run-end` in the spec's log -> refused `no-run`                  (R6)
E3.  {zero} `queueCap` of 0 or a negative number -> the config does not load; `queue` and `start` exit 2          (R1)
E4.  {non-array} `queueCap` is a string, an array or an object -> the config does not load; and a log line that
     is JSON but an array makes that log unreadable                                                               (R1, R3)
E5.  `queueCap` absent or 1.5 -> the config does not load, naming `queueCap`                                      (R1)
E6.  one fewer open run than the cap -> `start` proceeds; exactly at the cap -> `queue-full`; the cap lowered
     below the open count -> `queue-full`                                                                         (R5)
E7.  the refusal names every open run with its id and spec                                                        (R5)
E8.  a full queue: `start` appends nothing, makes no workspace, exits 1; `approve` still succeeds                (R5)
E9.  a stopped run (blocked, timeout, retries-exhausted) and an in-progress run do not count                      (R7)
E10. a run with a `landed` event, and a run with a `discarded` event, do not count                                (R3)
E11. delivered runs of two different specs count together                                                         (R3)
E12. another spec's log is damaged -> `queue` and `start` exit 2 and `start` appends nothing                      (R3, R4, R5)
E13. `discard` a delivered run -> the queue shrinks, `start` is accepted again; a second `discard` is `not-open`   (R6)
E14. `discard` a stopped run, or a run that was already landed -> `not-open`                                      (R6)
E15. `discard` leaves the run's workspace and branch in place                                                     (R6)
E16. the log accepts `landed` and `discarded` and still rejects an unknown type                                   (R2)
E17. the shipped config has `queueCap` 2, and `queue` reports it                                                  (R1, R4)
E18. a `.lock` file beside a log is not read as a log                                                             (R3)
E19. `queue` lists open runs oldest delivery first                                                                (R3, R4)
E20. one real run delivered through `rad-run run` shows up in `queue`, then `discard` clears it                    (R3, R6)

## Checks   (frozen at the run snapshot; the model may add tests, never edit or delete Frozen files)
Test titles carry rule/edge tags, e.g. `test('[R5][E6] start is refused exactly at the cap', ...)`.
C1  [R1,R2,E3,E4,E5,E16,E17]: node --test --test-name-pattern='\[R1\]|\[R2\]' v3/test/
C2  [R3,R7,E1,E9,E10,E11,E12,E18,E19]: node --test --test-name-pattern='\[R3\]|\[R7\]' v3/test/
C3  [R4,E17]: node --test --test-name-pattern='\[R4\]' v3/test/
C4  [R5,E6,E7,E8,E12]: node --test --test-name-pattern='\[R5\]' v3/test/
C5  [R6,E2,E13,E14,E15,E20]: node --test --test-name-pattern='\[R6\]' v3/test/

## Done
All checks pass. Scope clean. No frozen file modified. This spec lints clean under v3's own lint. The M2 gate
passes on this delivery within the review budget. In a scratch repository with `queueCap` 1, one real run
delivered through `rad-run run` makes `rad-run start` refuse with `queue-full` naming that run; after
`rad-run discard` the same `start` is accepted. The PRD's build order no longer lists `rad-gate --run`.
