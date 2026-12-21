# Let a repository declare setup commands for its checks
Intent: A maintainer can list shell commands in .rad/check-setup.json (for example composer install, a test APP_KEY, an asset build) that prepare a fresh checkout before the spec's checks run, so checks for repositories that need a build step can run at all. The list is read only from the approved snapshot commit, so a run can never change its own setup. Good means the same setup runs, in the same scrubbed environment, in all three places checks run, and a broken setup is reported as its own result instead of being mistaken for red or green checks.
Non-goals:
- No per-spec or per-check setup, no setup caching, no retry of a failed setup command.
- No new sandboxing: setup runs under the same environment scrubbing as the checks and has the same residual risks.
- No change to how checks are judged, to the checks' own timeout, or to repositories without the file.
- No setup for any place other than the draft-time executing lint, rad-run start's executing lint and the end gate.
Scope: v3/src/**
Deletes: none
Frozen: v3/test/check-setup-gate.test.js, v3/test/check-setup-start.test.js, v3/test/check-setup-draft.test.js, v3/test/helpers/scenario.js, v3/test/helpers/gate.js, v3/test/helpers/gitrepo.js, v3/test/helpers/spec.js, v3/test/helpers/runrepo.js, v3/test/helpers/draftfix.js, v3/test/helpers/launchrepo.js
Budget: default
Assumptions:
- The draft-time "approved snapshot commit" is the HEAD commit of the repository being drafted in (the commit the draft workspace is cloned from); a file the drafting session writes is never read.
- Setup commands run one at a time through sh -c, like checks, with the checkout as the working directory.
- Setup shares one throwaway HOME and one scrubbed environment with the checks of the same stage, so files a setup command leaves under HOME are visible to the checks.
- A setup command that is killed by the timeout or cannot be spawned counts as failed; its exit status is reported as -1, as for checks. Setup commands use the same timeout as a check.
- A file that is not valid JSON, is not an array, or holds an element that is not a string is a setup failure (setup-failed) that names .rad/check-setup.json, runs no command and no check; it is not silently ignored.
- A file that exists but is unreadable at the snapshot is treated like an invalid file.
- An empty array means no setup. An empty or blank command string is a no-op that exits zero, as sh -c would.
- The setup-failed result shapes: the end gate adds a failure with reason setup-failed, the command and exit fields and a detail string, leaves checks empty and exits 1; rad-run start refuses with reason setup-failed (not exec-lint) and a detail naming the command and exit status, and records no run-start; the draft adds one lint problem with rule setup-failed and a message naming the command and exit status, so the draft exits 1. For an invalid file the message or detail names .rad/check-setup.json instead of a command.
- When setup fails at the end gate the diff-based failures (scope, budget, weakening) are still judged as today; only the checks are skipped.
- Existing tests keep passing unchanged; the existing runChecks and runSpecChecks callers outside these three places keep their behaviour.
Credentials: none

## Rules   (what must be true, never how)
R1.  WHEN the approved snapshot commit contains .rad/check-setup.json holding a JSON array of strings, THE system SHALL run those commands in array order, each through the shell in the checkout, before any check runs, at the draft-time executing lint, at rad-run start's executing lint and at the end gate.
R2.  THE system SHALL take the setup commands only from the approved snapshot commit, so that a change to, addition of or deletion of the file in the run's head, or in the draft workspace, has no effect on which commands run.
R3.  THE system SHALL run setup commands with the same scrubbed environment and the same throwaway HOME as the checks of that stage.
R4.  WHEN a setup command exits non-zero, THE system SHALL run no later setup command and no check, SHALL report a distinct setup-failed result that names the command and its exit status, and SHALL NOT count any check as red or green.
R5.  WHEN the approved snapshot commit has no .rad/check-setup.json, or the file is an empty array, THE system SHALL behave exactly as it does without the feature.
R6.  WHEN .rad/check-setup.json at the approved snapshot commit is not a JSON array of strings, THE system SHALL run no setup command and no check and SHALL report setup-failed naming the file.

## Edge cases   (input -> expected, each tied to a rule)
E1.  {empty} the file holds [] -> no setup runs, checks run and are judged as without the feature   (R5)
E2.  {missing} the snapshot has no .rad/check-setup.json -> behaviour identical to today, never setup-failed   (R5)
E3.  {zero} a setup command exits with status zero -> the next command runs, and once all have exited zero the checks run   (R1)
E4.  {non-array} the file holds an object, a string, an array containing a non-string, or text that is not JSON -> setup-failed naming .rad/check-setup.json, no command and no check run   (R6)

## Checks   (frozen at the run snapshot)
C1  [R1,R2,R3,R4,R5,R6,E1,E2,E3,E4]: node --test v3/test/check-setup-gate.test.js
C2  [R1,R2,R3,R4,R5,R6,E1,E2,E3,E4]: node --test v3/test/check-setup-start.test.js
C3  [R1,R3,R4,R5,R6,E1,E2,E3,E4]: node --test v3/test/check-setup-draft.test.js

## Done
All three check files pass, the existing v3 test suite still passes, and a repository with .rad/check-setup.json at its snapshot gets its commands run, in order, in the scrubbed environment before the draft lint, the start lint and the end gate run any check, while a failing setup is reported as setup-failed and never as red or green checks.
