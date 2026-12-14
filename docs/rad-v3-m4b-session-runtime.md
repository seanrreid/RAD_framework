# RAD v3 M4b: session runtime (prompt, meter, blocked exit, decision log)
Size: normal   # computed: Scope uses a wildcard (v3/src/**)

Intent: The maintainer wants the part of the RAD v3 runner that the model session itself touches (PRD R11,
R12, R30, R38): the one runtime prompt it is given, a `rad meter` command to see its time and tokens, a
`rad blocked "<reason>"` command that ends the run when the spec is wrong or infeasible, and a decision log it
writes for the human reviewer. M4a launches a session and reads its stream only after it exits; this
milestone reads the stream as it arrives, so the meter is live and a blocked exit takes effect at once. "Good"
= a session can ask how long and how much it has left and get an honest answer, can stop the run with a reason
that survives in the event log and a report, and always knows where to write its decisions; and none of this
needs a human or a model to test.

Non-goals:
- Running the gate, retries, "blocked consumes no retry", the no-progress stop, gate-result events, the
  review-queue cap and failing the gate on a missing decision log (PRD R19, R21, R36, R37, R38's gate half; M4c).
  Here the decision-log path and a helper that judges it exist; nothing calls the helper yet.
- The delivery evidence, the PR-free evidence file and `rad land` (PRD R20, R39; M5).
- The `/rad` command and the drafting step (PRD R1, R24-R26, R31; M5). The task text is still supplied as a file.
- Dollar figures in the meter: they are only known when the session ends (PRD Q11).
- Making a runtime-prompt edit force `normal` size by path. Today only wildcards and the other R5 classes do;
  a `small` spec naming the prompt file explicitly would slip through. Recorded as a known gap.
- Any edit to harness/, scripts/, .rad/ or .claude/.

Scope: v3/src/**, v3/bin/rad, v3/prompt/**
Deletes: none
Frozen: v3/test/**
Budget: default
Assumptions:
- Module names, function signatures and JSON shapes are fixed by the frozen tests in v3/test/, which are the
  contract; the Rules describe behaviour, the tests pin the names.
- Tests use the fake `claude` of M4a, extended so a scenario can call `rad meter` and `rad blocked` from inside
  the "session". The real model is exercised only by the dogfood.
- `rad` is a placeholder name (PRD Q1). The session is told the absolute path of the executable in its prompt,
  so nothing needs to be on PATH.
- The session learns where to write by the environment variable `RAD_RUN_DIR`, the one variable added to the M4a
  allow-list (PRD R14); `rad` reads `meter.json` and writes `blocked.json` there. The launcher watches by polling,
  every 200 ms, so a blocked exit takes effect within a second.
- M4a's frozen test `[R6][E11]` compared the session argument to the bare prompt file. The session prompt is now
  the runtime prompt followed by the task file, so that one test is updated to compare against the composed
  prompt. `sessionEnv` gains an optional third argument, so its other M4a tests are unchanged.
- A word is a whitespace-separated token, placeholders included. The banned-phrase list is a heuristic, kept in
  `v3/prompt/banned-phrases.json` (PRD R11); its job is to catch a prompt drifting back into process steering.
- The decision log is `decision-log.md` in the run directory, which is outside the workspace and outside `.git`
  (M4a). Only its path and size are handled here; whether the decisions are right is the human's call (PRD R38).
Credentials: none

## Rules   (what must be true, never how)
Prompt
R1.  THE runtime prompt SHALL be one file, `v3/prompt/runtime.md`, of at most 250 words, containing none of the
     phrases in `v3/prompt/banned-phrases.json` (matched case-insensitively). A checking function SHALL return
     the problems it finds: `too-long` with the word count, and `banned-phrase` with the phrase. THE banned list
     loader SHALL fail unless the file is a JSON array of non-empty strings.
R2.  THE prompt file SHALL contain the placeholders `{{spec}}`, `{{decisionLog}}` and `{{rad}}`, and rendering SHALL
     replace each with its value. Rendering SHALL fail on a placeholder it has no value for, and on a value left
     unreplaced. The rendered prompt SHALL name the four tools, the spec path, `{{rad}} meter`,
     `{{rad}} blocked`, and the decision log path, and SHALL describe the runtime only (PRD R11).
R3.  THE session prompt SHALL be the rendered runtime prompt, a blank line, then the task file's text.
Live reading and the meter
R4.  THE launcher SHALL read the session's output line by line as it arrives. It SHALL write `meter.json` in the
     run directory before starting the session and again, atomically, after every assistant message, holding the
     start time, the ceiling in milliseconds, the turn count and the token counts so far. THE stream tracker
     SHALL expose the same summary as the stream function of M4a.
R5.  THE session environment SHALL gain exactly one variable, `RAD_RUN_DIR`, the run directory. WHEN `v3/bin/rad meter`
     runs THE command SHALL print elapsed time, remaining wall-clock (never negative) and the tokens used so far,
     and no dollar amount, and exit 0; IF `RAD_RUN_DIR` is unset or the meter file is unreadable THEN it SHALL
     exit 2 and say so.
Blocked exit
R6.  WHEN `v3/bin/rad blocked <reason...>` runs THE command SHALL write `blocked.json` (the reason and the time)
     in the run directory, print a confirmation and exit 0. A second call SHALL leave the first reason in place and
     exit 0. IF the reason is empty or whitespace, or `RAD_RUN_DIR` is unset, THEN it SHALL exit 2 and write nothing.
R7.  WHEN the launcher sees `blocked.json` THE launcher SHALL end the session at once, killing it and its child
     processes, append a `blocked` event holding the run id and the reason, then a `session-end` event with the
     outcome `blocked` and the reason, and exit 1. `blocked` SHALL take precedence over every other outcome.
     The workspace and branch SHALL be kept and nothing SHALL be delivered.
R8.  THE launcher SHALL write `report.json` in the run directory after every session: the run id, outcome,
     message, reason (null unless blocked), cost, tokens, duration, the branch name, the workspace path, and the
     decision log's path and size in bytes (0 when it does not exist).
Decision log
R9.  THE session SHALL be given the decision log path `decision-log.md` in the run directory. A helper SHALL judge a
     path as `missing` when the file does not exist, `empty` when it holds only whitespace, and fine otherwise.
Events
R10. THE event log SHALL accept the type `blocked`.
R11. `v3/bin/rad` SHALL be committed mode 100755.

## Edge cases   (input -> expected, each tied to a rule)
E1.  {empty} `rad blocked` with no reason, or only whitespace -> exit 2, `blocked.json` not written            (R6)
E2.  {missing} `rad meter` with `RAD_RUN_DIR` unset, or no meter file -> exit 2 with a message                  (R5)
E3.  {zero} the prompt file is empty -> the check reports a problem; `rad meter` before any turn prints
     zero tokens and zero turns                                                                                 (R1, R4, R5)
E4.  {non-array} the banned-phrase file is an object or a string, or holds a non-string -> loading fails        (R1)
E5.  a 250-word prompt passes; 251 words -> `too-long` with the count                                           (R1)
E6.  a banned phrase in any letter case -> `banned-phrase` naming it                                            (R1)
E7.  the shipped prompt passes the check and, rendered, names the tools, spec, meter, blocked and log path      (R1, R2)
E8.  an unknown placeholder, a missing value, or a leftover `{{` after rendering -> rendering fails             (R2)
E9.  the session's prompt argument is the rendered runtime prompt, a blank line, then the task text            (R3)
E10. `meter.json` exists before the first turn and its counts follow the assistant messages                    (R4)
E11. `rad meter` called from inside the session shows the tokens summed so far and a remaining time at or
     below the ceiling                                                                                          (R5)
E12. `rad meter` after the ceiling has passed -> remaining is zero, not negative                                (R5)
E13. `rad meter` output holds no dollar amount                                                                  (R5)
E14. the session sees `RAD_RUN_DIR` set to the run directory and no other new variable                          (R5)
E15. `rad blocked` from inside the session -> the session and its child are killed within seconds; events are
     session-start, blocked, session-end with outcome `blocked`; exit 1                                         (R7)
E16. two `rad blocked` calls -> the first reason is kept                                                        (R6)
E17. `blocked` wins over a timeout, an error result, or an over-budget result                                   (R7)
E18. `report.json` exists after completed and blocked sessions, with the fields                                 (R8)
E19. the decision log missing, empty, whitespace-only, and non-empty -> `missing`, `empty`, `empty`, fine       (R9)
E20. the decision log path is outside the workspace and has no `.git` segment                                    (R9)
E21. the blocked reason survives in the event log and the report after the run                                  (R7, R8)
E22. `v3/bin/rad` is mode 100755                                                                                (R11)
E23. the event log accepts a `blocked` event and still rejects an unknown type                                  (R10)

## Checks   (frozen at the run snapshot; the model may add tests, never edit or delete Frozen files)
Test titles carry rule/edge tags, e.g. `test('[R5][E13] meter output has no dollar amount', ...)`.
C1  [R1,R2,R3,E3,E4,E5,E6,E7,E8,E9]: node --test --test-name-pattern='\[R1\]|\[R2\]|\[R3\]' v3/test/
C2  [R4,R5,E2,E10,E11,E12,E13,E14]: node --test --test-name-pattern='\[R4\]|\[R5\]' v3/test/
C3  [R6,E1,E16]: node --test --test-name-pattern='\[R6\]' v3/test/
C4  [R7,E15,E17,E21]: node --test --test-name-pattern='\[R7\]' v3/test/
C5  [R8,R9,E18,E19,E20]: node --test --test-name-pattern='\[R8\]|\[R9\]' v3/test/
C6  [R10,R11,E22,E23]: node --test --test-name-pattern='\[R10\]|\[R11\]' v3/test/

## Done
All checks pass. Scope clean. No frozen file modified. This spec lints clean under v3's own lint. The M2 gate passes
on this delivery within the review budget. One real session, launched with `rad-run launch` in a scratch
repository, is told its tools, spec, meter, blocked command and decision log by the shipped runtime prompt,
calls `rad meter` and gets a plausible answer, writes the decision log it was asked for, and ends `completed`
for under $0.10.
