# Restore runCli JSDoc placement in runrepo helper
Intent: In v3/test/helpers/runrepo.js the JSDoc for runCli ("Run v3/bin/rad-run in cwd...") has drifted above inheritedEnv(). The maintainer wants each function documented by the comment directly above it: the runCli JSDoc back on runCli, and inheritedEnv documented by its own JSDoc block instead of a line comment. Good means documentation reads correctly and nothing behaves differently.
Non-goals:
- No change to behavior, exports, signatures or any other file.
- No rewording of the runCli JSDoc text.
- No export of inheritedEnv.
Scope: v3/test/helpers/runrepo.js
Deletes: none
Frozen: v3/test/runrepo-jsdoc.test.js, v3/test/runrepo-env.test.js
Budget: default
Edits-tests: v3/test/helpers/runrepo.js
Assumptions:
- The inheritedEnv JSDoc keeps the meaning of the existing line comment (parent env minus RAD_RUN_DIR; tests pass it via the env option).
- inheritedEnv stays module-private and stays defined where it is relative to runCli.
- Tests read the source text, since comment placement is not observable at runtime.
- The existing runrepo-env tests cover runtime behavior and remain unchanged.
Credentials: none

## Rules   (what must be true, never how)
R1.  WHEN runrepo.js is read, THE JSDoc block beginning "Run `v3/bin/rad-run` in `cwd`" SHALL be the comment directly above runCli, and SHALL appear exactly once.
R2.  WHEN runrepo.js is read, THE function inheritedEnv SHALL be preceded directly by its own JSDoc block that mentions RAD_RUN_DIR, and not by a line comment.
R3.  WHEN the module is imported, THE system SHALL expose the same exports as before and behave identically.

## Edge cases   (input -> expected, each tied to a rule)
E1.  {empty} no comment lines between the JSDoc and its function -> the block is adjacent to runCli (R1)
E2.  {missing} inheritedEnv with no JSDoc above it -> check fails; a JSDoc must be present (R2)
E3.  {zero} zero line comments left above inheritedEnv, and exactly one copy of the runCli JSDoc -> required (R1, R2)
E4.  {non-array} the inheritedEnv helper is not exported -> m.inheritedEnv stays undefined (R3)

## Checks   (frozen at the run snapshot)
C1  [R1,R3,E1,E3,E4]: node --test v3/test/runrepo-jsdoc.test.js v3/test/runrepo-env.test.js
C2  [R2,E2,E3]: node --test --test-name-pattern="inheritedEnv has its own JSDoc" v3/test/runrepo-jsdoc.test.js

## Done
runrepo.js has the runCli JSDoc directly above runCli and a JSDoc above inheritedEnv; the new test and runrepo-env tests pass.
