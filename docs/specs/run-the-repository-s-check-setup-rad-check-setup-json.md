# Run the repository's check setup in the run workspace before the session
Intent: A model session should be able to run the spec's checks itself instead of coding blind. When rad-run creates a run's workspace, it runs the repository's check setup (.rad/check-setup.json, read from the run's snapshot commit with readSetup) in that workspace before the model session starts, using the same scrubbed environment and throwaway HOME that checks use. A setup that fails stops the run early and visibly, with the workspace kept for a human to look at. A repository with no setup file launches exactly as it does today. Good means the session starts in a workspace that is ready for its checks, and a broken setup never costs a model session.
Non-goals:
- Changing how setup is read, validated or run for the start-time executing lint or for the gate; those keep working as they do.
- Retrying, repairing or skipping a failed setup.
- Giving the session itself the scrubbed environment or the throwaway HOME; only the setup commands get them.
- Running setup on resumed (retry) attempts in the same session.
- Cleaning up the kept workspace after a setup failure.
Scope: v3/src/**
Deletes: none
Frozen: v3/test/run-setup.test.js, v3/test/helpers/loopfix.js, v3/test/helpers/launchrepo.js, v3/test/helpers/runrepo.js, v3/test/helpers/gitrepo.js, v3/test/helpers/spec.js
Budget: default
Assumptions:
- Both commands that create a run workspace and start a session, rad-run launch and rad-run run, are covered, since they share one preparation step. The idea says "rad-run" without naming one.
- rad-run launch has no attempt loop, so on a setup failure it records the same single run-end as rad-run run does, prints it, and exits 1 (a run-end that is not delivered already exits 1).
- The run-end for a setup failure reuses the existing run-end fields: result is setup-failed and reason is the human-readable text naming the command (as written in the file) and its exit status; attempts is 0 and head is null.
- "Same scrubbed environment and throwaway HOME the checks use" means the scrubbed-environment and throwaway-HOME facilities the checks use, not the identical HOME directory the start-time lint used; setup in the run workspace gets a fresh throwaway HOME that is removed afterwards.
- Setup commands stop at the first one that fails, and later commands do not run, as in the existing setup runner.
- A setup file that cannot be used (not valid JSON, not an array of strings, unreadable at the snapshot) is a setup failure whose reason names .rad/check-setup.json, since there is no single command or exit status to name. This is reachable only when the snapshot's file changed meaning after start, or the run-start was recorded by other means, because start already refuses such a file.
- A command killed by the timeout or that cannot spawn counts as a failed command, reported with the existing exit-status convention.
- The setup failure is recorded after workspace creation, so no report.json, stream file or decision log is required for it.
- The setup is read with readSetup from the run's snapshot commit in the source repository, never from the workspace or a later commit.
Credentials: none

## Rules   (what must be true, never how)
R1.  WHEN rad-run launch or rad-run run creates a run's workspace and the run's snapshot commit declares setup commands, THE system SHALL run each command in order, in that workspace, with the scrubbed environment and a throwaway HOME, and SHALL finish the setup before the model session starts and before session-start is recorded.
R2.  THE system SHALL take the setup commands from .rad/check-setup.json at the run's snapshot commit, and SHALL NOT take them from a later commit or from files in the workspace.
R3.  WHEN a setup command exits non-zero, THE system SHALL run no later setup command, record no session-start, launch no session, record exactly one run-end whose result is setup-failed and whose reason names the failing command and its exit status, and keep the workspace; rad-run SHALL print that run-end and exit 1.
R4.  THE system SHALL run the setup in the run workspace once per run, and SHALL NOT run it there again for a retry in the same session; the end gate SHALL still run the setup in its own fresh checkout, as it does today.
R5.  WHEN the snapshot has no .rad/check-setup.json, or the file is an empty array, THE system SHALL launch the session exactly as it did before this change.
R6.  WHEN the setup file at the snapshot cannot be used, THE system SHALL treat it as a setup failure under R3 with a reason that names .rad/check-setup.json.

## Edge cases   (input -> expected, each tied to a rule)
E1.  {empty} the setup file is the empty array [] -> no setup command runs and the session launches as today.   (R5)
E2.  {missing} the snapshot has no .rad/check-setup.json -> no setup runs and the session launches as today.   (R5)
E3.  {zero} every setup command exits with status zero -> setup succeeds, the session launches, and no setup-failed run-end is recorded.   (R1)
E4.  {non-array} the setup file holds an object, a string, a boolean, or an array with a non-string -> a setup-failed run-end naming .rad/check-setup.json, no session, workspace kept.   (R6)

## Checks   (frozen at the run snapshot)
C1  [R1,R2,R3,R4,R5,R6,E1,E2,E3,E4]: node --test v3/test/run-setup.test.js

## Done
node --test in v3 passes, including the new test/run-setup.test.js: setup runs in the run workspace before the fake session starts (in a scrubbed environment, throwaway HOME, from the snapshot commit), a failing setup leaves exactly one setup-failed run-end and a kept workspace with no session, setup runs once across retries, and a repository with no setup file or an empty one launches as before.
