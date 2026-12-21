# Setup failures carry the command's output tail
Intent: When a setup command from .rad/check-setup.json fails, the setup-failed result includes the last 600 characters of that command's combined stdout and stderr, the way failed checks already carry an output tail, so a human can see why composer install or npm ci failed without rerunning it. Good means the reason is visible wherever setup-failed is reported (run workspace at rad-run start, draft time, end gate), while the command and exit status are reported exactly as today.
Non-goals:
- Changing which commands run, their order, env, timeout or stop-at-first-failure behaviour.
- Capturing output of commands that succeed.
- Adding output to the report of an unusable setup file.
Scope: v3/src/**
Deletes: none
Frozen: v3/test/setup-output.test.js
Budget: default
Assumptions:
- The output is exposed as an "output" field on the setup-failed result and is also appended to the existing detail text (after the unchanged command and exit message), so it reaches run-end reasons, draft lint messages and gate failures with no new plumbing.
- "Combined" means both streams are included; their relative interleaving is not specified.
- A failing command that prints nothing has an empty output string.
- A command killed by timeout or failing to spawn counts as failed and carries whatever output it produced.
- Tests exercise the shared setup runner directly plus the run-start path; draft and gate paths share that runner.
Credentials: none

## Rules
R1. WHEN a setup command fails, THE setup-failed result SHALL include that command's combined stdout and stderr, in its detail and as a separate output value.
R2. WHEN the combined output is longer than 600 characters, THE result SHALL include only its last 600 characters.
R3. THE setup-failed result SHALL keep reporting the failed command and its exit status as before, and an unusable setup file SHALL be reported as before with no command output; success yields no result.
R4. WHEN a setup command fails at rad-run start, THE run-end reason SHALL include the output tail.

## Edge cases
E1. {empty} a failing command prints nothing -> output is the empty string, command and exit unchanged   (R1)
E2. {missing} no .rad/check-setup.json -> no commands run and no setup-failed result   (R3)
E3. {zero} a command exits zero while printing output -> no result, output not reported   (R3)
E4. {non-array} setup file holds a non-array -> reported as unusable as today, with no output   (R3)

## Checks
C1  [R1,R2,R3,R4,E1,E2,E3,E4]: node --test v3/test/setup-output.test.js

## Done
node --test v3/test/setup-output.test.js passes, and the existing setup tests (run-setup, check-setup-start, check-setup-gate, check-setup-draft) still pass.
