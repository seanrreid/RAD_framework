# RAD v3 M4c-1b: tell the session to write its decision log with Bash
Size: normal   # computed: Scope uses a wildcard (v3/prompt/**), which is also how PRD R11 gets a prompt edit its normal-size spec

Intent: The maintainer wants a real `rad-run run` to be able to deliver. M4c-1's first real run ended `blocked`
because the decision log (PRD R38) lives outside the workspace and the session's `Write` tool, confined there by
`--restricted`, refused the path. The model treats a refused path as a boundary it must not work around, so it
never fell back to Bash and, after two gate failures on the missing log, stopped the run. A probe confirmed the
cure: told in the prompt that its file tools cannot reach the log and to write it with Bash, the model did so on
the first try for under a cent. This milestone is that one change to the runtime prompt, and the re-run of the
M4c-1 dogfood that its Done criterion was waiting for. "Good" = the shipped prompt names Bash as the way to write
the log, still fits the runtime-prompt limits, and a real run that fails the gate once and passes on the resumed
retry ends `delivered`.

Non-goals:
- Moving the decision log inside the workspace, or letting the file tools reach the run directory
  (`--add-dir`). Both change the frozen command line or the "outside the repository tree" rule (PRD R38).
- Any change to the loop, the launcher, the gate or the command line. This is prompt text only.
- Teaching the session any other way around a tool restriction. The log is the one exception, named as such.
- Any edit to harness/, scripts/, .rad/ or .claude/.

Scope: v3/prompt/**
Deletes: none
Frozen: v3/test/**
Budget: default
Assumptions:
- Tests read the shipped `v3/prompt/runtime.md`, render it as the launcher does, and look at the text. The
  wording is heuristic (PRD R11); the tests pin what the prompt must say, not how.
- The probe behind this spec ran the real model with the same flags as the launcher: asked to write a log outside
  its workspace with the sentence of R1 in its prompt, it wrote the log through Bash (cost $0.009).
- The existing runtime-prompt tests (word limit, banned phrases, placeholders, what the rendered text names) stay
  frozen and must still pass; this spec adds to them.
Credentials: none

## Rules   (what must be true, never how)
R1.  THE rendered runtime prompt SHALL tell the session to write the decision log with Bash and SHALL give the
     reason: its file tools reach the workspace only. The instruction SHALL name the log's path, so the session
     has the destination and the tool in the same place.
R2.  THE rendered runtime prompt SHALL keep its statement that nothing outside the workspace is the session's to
     change, and SHALL name the decision log as the one exception.
R3.  THE runtime prompt SHALL still be at most 250 words, free of every banned phrase, hold the placeholders
     `{{spec}}`, `{{decisionLog}}` and `{{rad}}`, and, rendered, name the four tools, the spec path, the meter
     command, the blocked command and the decision log path (PRD R11; M4b R1, R2).

## Edge cases   (input -> expected, each tied to a rule)
E1.  {missing} the template has no hard-coded log path: the destination comes from the `{{decisionLog}}`
     placeholder, so a render with no value for it fails                                                    (R1, R3)
E2.  the instruction and the path share one passage: the word Bash and the rendered log path appear within
     the same sentence or the next one                                                                      (R1)
E3.  the reason is stated: the passage says the file tools (Write, Edit) reach only the workspace              (R1)
E4.  the exception is stated: the sentence saying nothing outside the workspace is the session's to change
     also mentions the decision log                                                                          (R2)
E5.  the prompt is exactly at or under 250 words once the new text is in, rendered with real-length paths       (R3)
N/A {empty}: the prompt is a shipped file, not caller input; an empty prompt is already rejected by M4b's check.
N/A {zero}: nothing here takes a number.
N/A {non-array}: nothing here takes a list.

## Checks   (frozen at the run snapshot; the model may add tests, never edit or delete Frozen files)
Test titles carry rule/edge tags, e.g. `test('[R1][E2] the prompt names Bash and the log path together', ...)`.
C1  [R1,E1,E2,E3]: node --test --test-name-pattern='\[R1\]' v3/test/
C2  [R2,E4]: node --test --test-name-pattern='\[R2\]' v3/test/
C3  [R3,E5]: node --test --test-name-pattern='\[R3\]' v3/test/
    Baseline: green the current prompt already meets these limits; the check guards that the new text stays inside them

## Done
All checks pass. Scope clean. No frozen file modified. This spec lints clean under v3's own lint. The M2 gate
passes on this delivery. One real `rad-run run` in a scratch repository, whose check needs `src/app.js` to be
exactly `hi` plus a newline and whose task has the session write `hi` with the Write tool and run no checks,
ends `delivered` after failing the gate once and passing on the resumed retry, with a non-empty decision log,
for under $0.15. That run is also the one M4c-1's own Done criterion was waiting for.
