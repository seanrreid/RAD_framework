# Executing lint at draft review
Intent: When rad-run draft finishes a draft, the maintainer sees at once any check that already passes before the change, instead of finding it only when rad-run start refuses the spec. Good means the draft result's lint list carries the same message start would give, with no change to what the drafting session can do.
Non-goals:
- Does not change the drafting session's tools, prompt, model, budget or time ceiling.
- Does not run the executing lint inside the drafting session, or give the session a way to run checks.
- Does not change rad-run start, approve or the static lint.
- Does not run checks for drafts that did not complete or whose static lint already failed.
Scope: v3/src/**
Deletes: none
Frozen: v3/test/draft-exec-lint.test.js, v3/test/helpers/draftfix.js, v3/test/helpers/runrepo.js, v3/test/helpers/launchrepo.js, v3/test/helpers/gitrepo.js, v3/test/helpers/spec.js
Budget: default
Assumptions:
- "Completes" means the session's verdict is completed and it did not end by asking a question; a drafted result after an answered question counts.
- Each passing check becomes one entry in the result's lint list with the same shape and wording start's exec-lint refusal uses (line, rule R6, message "check Cn passes pre-change; a check must fail before the change").
- Other executing-lint findings (for example a Baseline: green check without a reason) are reported the same way start reports them, since they come from the same stage.
- The draft's exit code follows the existing rule: non-empty lint list means exit 1; the drafted files are still copied.
- The workspace is the draft's clone after the session ended; it is not copied or cleaned up differently from today.
- Skipping when "the static lint already failed" means the lint list holds only the static problems.
- The check timeout is the same one start uses.
Credentials: none

## Rules   (what must be true, never how)
R1.  WHEN a draft completes and its static lint is clean THE system SHALL run the executing lint on the spec's checks and list in the draft result's lint every finding start would give, each with the same message, rule and line shape.
R2.  WHEN the executing lint runs for a draft THE system SHALL run each check in the draft's workspace (HEAD plus the drafted files), after the drafting session has ended, and never in the user's repository.
R3.  WHEN the executing lint runs for a draft THE system SHALL run each check with the same scrubbed environment (allow-listed variables, throwaway HOME) that start uses.
R4.  WHEN the static lint of a drafted spec fails THE system SHALL NOT run any check and SHALL report only the static problems.
R5.  WHEN a draft did not complete, or the session ended with a question, THE system SHALL NOT run any check and SHALL add no executing-lint finding.
R6.  THE drafting session SHALL keep exactly its current tools (Read, Glob, Grep, Write) and run once.

## Edge cases   (input -> expected, each tied to a rule)
E1.  {empty} the session only asks a question and writes no files -> no check runs, the result has no lint list   (R5)
E2.  {missing} a check names a frozen file the session never wrote -> the check fails, so nothing is reported   (R1)
E3.  {zero} the drafted spec has no checks -> static lint fails, no check runs, no executing-lint finding   (R4)
N/A {non-array}: a drafted spec's checks come from parsing text, never from a caller-supplied value; an unparsable spec fails the static lint, which R4 covers.

## Checks   (frozen at the run snapshot)
C1  [R1,R2,R3,R4,R5,R6,E1,E2,E3]: node --test v3/test/draft-exec-lint.test.js

## Done
The new draft-exec-lint tests pass, the existing draft tests still pass, and a draft whose check already passes shows the "passes pre-change" message in its lint list with exit 1.
