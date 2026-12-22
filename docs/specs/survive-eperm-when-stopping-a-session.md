# Survive EPERM when signalling a finished session
Intent: When a session ends, the launcher signals its whole process group so no child is left running. On macOS that signal sometimes fails with EPERM although the session is already gone, and the launcher then crashes before it writes the report and the session-end event. The run is left in the log with no ending. Good means the launcher always finishes: it records how the session ended, whatever the operating system answers to that signal.
Non-goals:
- This will not change when a session is stopped, the grace period, or which signals are sent.
- This will not change how errors other than EPERM and ESRCH are treated.
- This will not repair runs that already lack a session-end event.
Scope: v3/src/launch.js
Deletes: none
Frozen: v3/test/launch-eperm.test.js
Budget: default
Assumptions:
- The likely cause is that only dead, not yet reaped processes are left in the group; Linux answers ESRCH there. The fix does not depend on that being the cause.
- EPERM is not swallowed: one line naming the signal and the error is added to the session's captured stderr, which the launcher already saves in the run directory. ESRCH stays silent, as today.
- The draft step uses the same function, so it gets the fix as well.
Credentials: none

## Rules
R1.  WHEN signalling the process group fails with EPERM THE launcher SHALL still report the session's end, with the same exit code, output, blocked reason and timeout flag as without the error.
R2.  WHEN signalling the process group fails with EPERM THE launcher SHALL add a line naming the signal and EPERM to the captured stderr, after anything the session wrote there.
R3.  IF the first stop signal fails with EPERM and the session is still running THEN THE launcher SHALL still kill it after the grace period.

## Edge cases
E1.  {empty} a session that prints nothing and exits 0 -> reported with empty output and exit code 0   (R1)
E2.  {missing} no blocked file and no timeout, a plain exit -> blocked is null and timedOut is false   (R1)
E3.  {zero} the stop signal reaches no process -> the kill after the grace period ends the session   (R3)
N/A {non-array}: nothing here takes a list.

## Checks
C1  [R1,E1,E2]: node --test --test-name-pattern="\[R1\]" v3/test/launch-eperm.test.js
C2  [R2]: node --test --test-name-pattern="\[R2\]" v3/test/launch-eperm.test.js
C3  [R3,E3]: node --test --test-name-pattern="\[R3\]" v3/test/launch-eperm.test.js

## Done
All checks pass, and the existing v3/test/blocked.test.js, v3/test/launch.test.js, v3/test/loop.test.js and v3/test/draft.test.js still pass.
