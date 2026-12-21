# Make two drafting slips fail the spec lint
Intent: A spec whose check command changes directory, or whose Scope and Frozen lists share a path, is a drafting slip that only surfaces late (checks run from the repository root; frozen files can never be edited). The maintainer wants the spec lint to reject both at once with a message the drafting session can act on, and wants the draft prompt to warn about both so the slips are not made. Good means: each slip fails lint with a clear message, the prompt names both rules, and specs already in docs/specs are unaffected.
Non-goals:
- No change to how checks are executed or to which directory they run in.
- No new lint for other drafting slips.
- No rewriting of specs already in docs/specs.
Scope: v3/src/lint-static.js, v3/prompt/draft.md, v3/test/lint-edits-existing-test.test.js
Deletes: none
Frozen: v3/test/lint-drafting-slips.test.js, v3/test/helpers/spec.js
Edits-tests: v3/test/lint-edits-existing-test.test.js
Budget: default
Assumptions:
- "Contains a cd step" means cd is a command word at the start of the command or after a separator (&&, ||, ;, a pipe, a newline or an opening parenthesis); cd appearing only as an argument or inside another word is not a step.
- "Listed in both" also covers a Scope entry that a Frozen entry covers (for example Scope frozen/a.js with Frozen frozen/**), since such a file can never be edited either. A Frozen entry lying inside a wider Scope glob is not an overlap.
- Both failures use the existing lint failure shape and make rad-lint exit 1. The cd message contains the words "repository root"; the overlap message contains the path and the words "both Scope and Frozen".
- The existing test v3/test/lint-edits-existing-test.test.js has one case that puts the same file in Scope and Frozen; that case becomes invalid under the new rule, so the file is in Scope and under Edits-tests for the change to adjust it. It is not frozen.
- The new test file is not in Scope because it is Frozen; it already exists at the run snapshot.
- Specs in docs/specs are checked only for not triggering either new message, not for passing every other lint.
Credentials: none

## Rules   (what must be true, never how)
R1.  WHEN a check command starts with cd or contains a cd step THE spec lint SHALL fail the spec with a message saying checks run from the repository root.
R2.  WHEN a path is listed in both Scope and Frozen THE spec lint SHALL fail the spec with a message naming that path and saying it is in both Scope and Frozen.
R3.  WHEN a spec already in docs/specs is linted THE spec lint SHALL NOT report either new failure for it.
R4.  THE draft prompt SHALL tell the drafting session that check commands run from the repository root and must not use cd, and that a path must not be in both Scope and Frozen, while keeping its placeholders.

## Edge cases   (input -> expected, each tied to a rule)
E1.  {empty} Frozen is none while Scope names a file -> no overlap failure   (R2)
E2.  {missing} a Scope file that is absent from Frozen -> lint passes   (R2)
E3.  {zero} a check command with no cd step, including cd as an argument or inside a word like abcd.js -> no cd failure   (R1)
N/A {non-array}: Scope, Frozen and check commands are plain text fields, so no list-typed input can arrive.

## Checks   (frozen at the run snapshot)
C1  [R1,R2,R3,R4,E1,E2,E3]: node --test v3/test/lint-drafting-slips.test.js

## Done
node --test v3/test/lint-drafting-slips.test.js passes, the rest of the v3 test suite still passes (with the one Scope-and-Frozen case in v3/test/lint-edits-existing-test.test.js adjusted), and v3/prompt/draft.md names both rules.
