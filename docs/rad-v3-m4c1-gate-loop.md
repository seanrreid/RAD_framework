# RAD v3 M4c-1: the gate loop (judge, retry, deliver)
Size: normal   # computed: Scope uses a wildcard (v3/src/**)

Intent: The maintainer wants the runner to close its loop (PRD R19, R20's state half, R21, R23, R36, R38's gate
half): after a session ends, the model-free end gate judges the work; a pass marks the run delivered; a failure
sends the failing output back to the SAME session for a bounded number of retries that share the run's ceiling;
and a retry that changes nothing stops the run instead of burning budget. M4a launches one session and M4b gives it
a runtime; this milestone is the first time the human can run one command and get either a delivered branch with
its evidence in the event log, or a stopped run with a named reason. The M4 resume spike (PRD Q11) fixed the
mechanics: `--resume <session id>` works with the same flags, cost is cumulative across resumes and the budget
flag is per invocation. "Good" = every run ends with exactly one result event naming why; a retry never gets more
budget than the run has left; and nothing is pushed, merged, or written to the source repository.

Non-goals:
- The review-queue cap, `rad-gate --run` and anything that reads the loop's events back (PRD R37; M4c-2).
- The delivery evidence file, the pull-request-free landing and `rad land` (PRD R20's evidence half, R39; M5).
- The `/rad` command and the drafting step (M5). The task text is still supplied as a file.
- Changing the end gate. It is called as it is; its failure details are what the retry message is built from.
- Cleaning up the session transcripts that persistence writes under `~/.claude/projects/` (known gap, below).
- Dollar accounting for sessions that were killed: they report no cost (PRD Q5). Retries only follow a session
  that ended with a result, so the shared ceiling is always computed from a known cost.
- Any edit to harness/, scripts/, .rad/ or .claude/.

Scope: v3/src/**, v3/bin/rad-run, v3/run.config.json
Deletes: none
Frozen: v3/test/**
Budget: default
Review budget: 500   # raised from the 400 default: loop, retry message and a refactor of the launcher share one test surface
Assumptions:
- Module names, function signatures and JSON shapes are fixed by the frozen tests in v3/test/, which are the
  contract; the Rules describe behaviour, the tests pin the names.
- Tests use the fake `claude` of M4a/M4b, extended to behave differently per invocation and to edit files in its
  working directory; the real model is exercised only by the dogfood.
- This milestone changes older frozen tests, and says so: M4a's command-line expectations lose
  `--no-session-persistence` (R2), the test config gains `retries` (R1), and session events gain `attempt` and
  `sessionId` (R3). `rad-run launch` keeps its behaviour (one session, no gate, no retry) apart from those.
- The M2 gate is called as it is, with the workspace as its repository, the run's snapshot and the new head. Its
  failures already carry a short tail of a failing check's output in `detail`; the retry message passes that on.
- Commits in the workspace are made by `rad <rad@localhost>` with hooks disabled, on the run's branch, one per
  attempt that changed something. A session that changed nothing makes no commit, so the gate sees an empty diff.
- Two attempts "make no progress" when their commits have the same tree and their failures have the same
  signature: the sorted list of `<reason>:<check id | signal | path>`.
- Total attempts are 1 plus `retries`. `retries` is read from config, shipped as 2 (PRD R19).
- Persisted transcripts land under the real home in `~/.claude/projects/<workspace path slug>/`. They are left in
  place; deleting them is a later decision.
Credentials: none

## Rules   (what must be true, never how)
Config and session
R1.  THE runner config SHALL have `retries`, a non-negative integer; loading SHALL fail naming it when it is absent,
     negative, fractional or not a number. The shipped value SHALL be 2.
R2.  THE session command line SHALL no longer contain `--no-session-persistence`. WHEN a session id is given THE
     command line SHALL carry `--resume <id>` directly after the prompt, with every other flag unchanged.
R3.  THE stream summary SHALL expose the `session_id` from the `init` event as `sessionId` (null when absent), and
     every `session-end` event SHALL carry `sessionId` and the `attempt` number (1 for the first session).
The loop
R4.  WHEN `v3/bin/rad-run run --spec <path> --prompt-file <file> [--run <id>] [--config <file>] [--gate-config <file>]`
     runs THE command SHALL apply the preconditions of `launch` (a `run-start` for the spec, no earlier
     `session-start`, a readable prompt and config; refusals `no-run` and `already-launched`), then run attempts
     until the run ends, print the final `run-end` event as one JSON object, and exit 0 when the result is
     `delivered`, 1 for any other result or refusal, and 2 for usage errors and unexpected errors.
R5.  WHEN an attempt's session ends with any outcome other than `completed` THE run SHALL end with that outcome as
     its result (`blocked`, `timeout`, `over-budget`, `session-error` or `no-result`), the gate SHALL NOT run, and no
     retry SHALL be started, whatever retries remain. A `blocked` exit consumes no retry because it ends the run.
R6.  WHEN an attempt's session ends `completed` THE loop SHALL commit every change in the workspace to the run's
     branch (no commit when nothing changed), run the end gate with the workspace as its repository, the run's
     snapshot and the resulting head, and treat a missing or whitespace-only decision log as one more gate failure
     with reason `decision-log` (PRD R38). The attempt passes only when the gate has no failure.
R7.  AFTER every gate THE loop SHALL append a `gate-result` event holding the run id, the attempt, whether it
     passed, the failures (reason, and check id, signal, path or detail where the gate gives them), the
     reviewable lines, the review budget in force, the tamper findings, the model of that attempt's session and
     the head commit (PRD R21, R23).
R8.  WHEN an attempt passes THE run SHALL end with the result `delivered`: the branch and workspace are kept,
     nothing is pushed or merged, and the source repository's working tree, index, branches and refs are
     unchanged.
Retries
R9.  WHEN an attempt fails the gate AND attempts remain (at most 1 plus `retries` in all) AND the ceiling has
     budget left AND the attempt made progress (R12) THEN the loop SHALL resume the same session with the
     failing output as the new prompt, in the same workspace and with the same model and flags.
R10. THE retry message SHALL name the attempt number and the number allowed, and list every failure of the gate:
     each failed check with its id, command and the output tail the gate kept; each out-of-scope or undeclared
     deleted path; for an over-budget diff the overage and the per-file line counts; each weakening signal with
     its path; and a missing decision log. It SHALL ask the session to fix them and to run the checks itself.
R11. THE retries SHALL share the run's ceilings (PRD R13, E22): each resume SHALL be given the dollars left
     (the run's dollar ceiling minus the cumulative cost the last result reported) as its budget flag, and the
     wall-clock left (the run's ceiling minus the time since the run's first session started) as its time
     limit. IF either is zero or less THEN the run SHALL end with the result `budget-exhausted` without starting a
     session.
R12. IF an attempt's commit has the same tree as the previous attempt's AND its failures have the same signature
     THEN the run SHALL end with the result `no-progress` without a further retry (PRD R36). The comparison starts
     at the second attempt.
R13. WHEN the last attempt fails THEN the run SHALL end with the result `retries-exhausted`, keeping the branch.
     IF a retry is needed and the previous session reported no session id THEN the run SHALL end with the result
     `no-session`.
R14. THE live meter SHALL show turns and tokens summed over all attempts of the run, with the run's own start
     time and ceiling, so `rad meter` after a retry still reports the whole run's time and tokens.
Events and report
R15. THE event log SHALL accept `gate-result` and `run-end`. EVERY run started by `run` SHALL end with exactly one
     `run-end` event holding the run id, the result, a reason (the outcome or failure that ended it, or null when
     delivered), the number of attempts and the final head commit (null when nothing was committed). `report.json`
     SHALL gain the `result` and an `attempts` list with, for each attempt, its outcome, whether it passed, its
     reviewable lines and its failure reasons.

## Edge cases   (input -> expected, each tied to a rule)
E1.  {empty} the session changed nothing -> no commit, the gate sees an empty diff, the attempt fails          (R6)
E2.  {missing} no decision log, or a whitespace-only one, with every check passing -> the attempt fails with
     reason `decision-log`; once the session writes it the retry passes                                          (R6, R9)
E3.  {zero} `retries` is 0 -> the first failure ends the run `retries-exhausted`, no resume                      (R9, R13)
E4.  {non-array} config `retries` is a string, an array, or an object -> the config fails to load, exit 2       (R1)
E5.  `retries` is absent, -1 or 1.5 -> the config fails to load naming `retries`                                 (R1)
E6.  the command line of a first session has no `--no-session-persistence` and no `--resume`                    (R2)
E7.  a retry's command line carries `--resume <id>` directly after the prompt, and nothing else differs except
     the prompt and the budget flag                                                                              (R2, R9, R11)
E8.  `init` without a session id -> `sessionId` is null                                                         (R3)
E9.  the first attempt passes -> one `session-end`, one `gate-result`, `run-end` delivered, exit 0               (R5-R8)
E10. the first attempt fails and the retry passes -> two `session-end`s (attempts 1 and 2), two `gate-result`s,
     `run-end` delivered with 2 attempts                                                                         (R7-R9)
E11. every attempt fails with a different failure -> 1 plus `retries` attempts, then `retries-exhausted`          (R9, R13)
E12. a failing check -> the retry message names its id, command and output tail                                  (R10)
E13. an out-of-scope path, an undeclared deletion, an over-budget diff, a weakening signal -> each appears in the
     retry message, over-budget with the overage and per-file counts                                             (R10)
E14. a retry makes the same tree and the same failures -> `no-progress` after attempt 2, no attempt 3            (R12)
E15. a retry changes the tree but fails the same way, or keeps the tree but fails differently -> it continues   (R12)
E16. `blocked` in the first or a later attempt -> result `blocked`, no gate for that attempt, no more attempts   (R5)
E17. a timeout, an error result, an over-budget result or no result in any attempt -> that outcome is the result,
     no gate, no retry                                                                                           (R5)
E18. a retry's dollar flag is the ceiling minus the cumulative cost so far; its time limit is the time left      (R11)
E19. nothing is left after a failed attempt -> `budget-exhausted`, no session started                           (R11)
E20. attempt 1 reported no session id and the gate failed -> `no-session`, no resume                              (R13)
E21. `rad meter` after attempt 2 shows the turns and tokens of both attempts                                     (R14)
E22. every `gate-result` carries the model of its own attempt                                                    (R7)
E23. a session that edits a Frozen file -> the gate restores it, the tamper finding is in the `gate-result`      (R7)
E24. a second `run` for the same run id -> refused `already-launched`; an unknown run -> `no-run`                (R4)
E25. the source repository after delivered and after every stopped result -> unchanged                           (R8)
E26. `run-end` is the last event of every run, appears once, and the report's `attempts` list matches the
     `gate-result` events                                                                                        (R15)
E27. `launch` still runs one session, makes no commit, runs no gate and starts no retry                          (R4)

## Checks   (frozen at the run snapshot; the model may add tests, never edit or delete Frozen files)
Test titles carry rule/edge tags, e.g. `test('[R12][E14] an unchanged retry stops with no-progress', ...)`.
C1  [R1,R2,R3,E4,E5,E6,E7,E8]: node --test --test-name-pattern='\[R1\]|\[R2\]|\[R3\]' v3/test/
C2  [R4,R5,E16,E17,E24,E27]: node --test --test-name-pattern='\[R4\]|\[R5\]' v3/test/
C3  [R6,R7,R8,E1,E2,E9,E22,E23,E25]: node --test --test-name-pattern='\[R6\]|\[R7\]|\[R8\]' v3/test/
C4  [R9,R10,R13,E3,E10,E11,E12,E13,E20]: node --test --test-name-pattern='\[R9\]|\[R10\]|\[R13\]' v3/test/
C5  [R11,R12,E14,E15,E18,E19]: node --test --test-name-pattern='\[R11\]|\[R12\]' v3/test/
C6  [R14,R15,E21,E26]: node --test --test-name-pattern='\[R14\]|\[R15\]' v3/test/

## Done
All checks pass. Scope clean. No frozen file modified. This spec lints clean under v3's own lint. The M2 gate passes
on this delivery within the review budget. One real run through `rad-run run` in a scratch repository, with a
check that the obvious first attempt fails (a trailing newline), ends `delivered` after the gate's failure is fed
back to the resumed session, in at most 3 attempts and for under $0.15 in total.
