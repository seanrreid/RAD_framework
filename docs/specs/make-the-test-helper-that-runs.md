# Test helper that runs rad-run drops the inherited RAD_RUN_DIR
Intent: The maintainer wants the suite to pass when it runs inside a model session, where RAD_RUN_DIR is set in the environment. The helper that spawns rad-run for tests must not hand that inherited RAD_RUN_DIR to the child, so human-only commands such as land and clean are not refused as inside-session. A test that wants RAD_RUN_DIR in the child sets it explicitly. Good means the land and clean tests give the same results with or without RAD_RUN_DIR in the parent.
Non-goals:
- Does not change how rad-run, land or clean treat RAD_RUN_DIR.
- Does not strip any other inherited variable.
- Does not change any existing test file.
Scope: v3/test/helpers/runrepo.js
Deletes: none
Frozen: v3/test/runrepo-env.test.js
Budget: default
Edits-tests: v3/test/helpers/runrepo.js
Assumptions:
- Only the runCli helper in runrepo.js needs the change; runRepo's run, approve and start all go through it.
- Other helpers that spawn rad-run or rad directly (for example radbin.js) are out of scope because the idea names only runrepo.js.
- An explicit RAD_RUN_DIR in the env option, including an empty string, is passed to the child exactly as given.
- Existing tests that pass RAD_RUN_DIR explicitly (such as the land inside-session test) keep their meaning and are not edited.
- The new test file reuses the existing landfix helper, so landfix.js and gitrepo.js are used but not changed.
Credentials: none

## Rules
R1. WHEN the test runner spawns rad-run and RAD_RUN_DIR is set in the parent process environment, THE test helper SHALL NOT pass that inherited value to the child.
R2. WHEN a test passes RAD_RUN_DIR in the env option of the runner, THE test helper SHALL pass that value to the child.
R3. WHEN the test runner spawns rad-run, THE test helper SHALL still pass the rest of the parent environment to the child.

## Edge cases
E1.  Parent has RAD_RUN_DIR set to a path, land on a delivered run -> land succeeds, not refused inside-session.   (R1)
E2.  Parent has RAD_RUN_DIR set to a path, clean with an empty home -> not refused inside-session and exits 0.   (R1)
E3.  Parent has RAD_RUN_DIR set and the test passes a different RAD_RUN_DIR explicitly -> land is refused inside-session, and the next call without it succeeds.   (R2)
E4.  {empty} {missing} Parent RAD_RUN_DIR is the empty string, or is not set at all -> land succeeds.   (R1)
E5.  Parent has RAD_RUN_DIR set and the test passes an empty RAD_RUN_DIR explicitly -> land succeeds and the rest of the environment (such as PATH) still reaches the child.   (R2,R3)
N/A {zero}: the helper takes no count or quantity.
N/A {non-array}: the helper takes no list input; env is an object and args is unchanged.

## Checks
C1  [R1,R2,R3,E1,E2,E3,E4,E5]: node --test v3/test/runrepo-env.test.js

## Done
node --test v3/test/runrepo-env.test.js passes, and the existing suite gives the same results when run with RAD_RUN_DIR set and when it is unset.
