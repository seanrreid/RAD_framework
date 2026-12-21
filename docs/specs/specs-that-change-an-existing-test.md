# Lint specs that change an existing test without declaring it
Intent: A spec whose Scope includes an existing test file must declare it under Edits-tests, or the end gate blocks the run as test-edited. The maintainer wants that caught at spec lint time, with the file named, instead of at the end gate, and wants the drafting session told up front to declare such files. Good means a spec that would be test-edited at the gate never passes lint, and a spec that is fine (new test files, non-test files, frozen files) is never newly rejected.
Non-goals:
- Does not change the end gate or its test-edited judgement.
- Does not require declaring test files that do not exist yet.
- Does not change how Edits-tests entries are validated or how Size is computed.
- Does not add new gate config keys; the existing testPaths are used.
Scope: v3/src/lint-static.js, v3/src/cli.js, v3/src/draft.js, v3/prompt/draft.md
Deletes: none
Frozen: v3/test/lint-edits-existing-test.test.js, v3/test/helpers/spec.js
Budget: default
Assumptions:
- "Existing in the repository" means the Scope entry names a regular file under the repository root, which is the current working directory of the lint run (rad-lint, the draft lint and the gate lint all run from the repo root); the implementation may thread the root through where a caller runs elsewhere.
- Only explicit file entries are judged: wildcard entries and directory entries are not existing files, so they are never flagged.
- "Covered by testPaths" uses the same glob matching as the gate config's other path lists, with the config loaded the way the Review budget lint loads it.
- "Listed under Edits-tests" and "Frozen excluded" use the same path-coverage matching the rest of the lint uses, so an entry covered by an Edits-tests or Frozen pattern counts.
- A failure is reported once per undeclared file, with the file path in the message, under the existing Edits-tests lint rule tag R35.
- The prompt wording is checked loosely: it must mention Edits-tests, Scope and "existing test file".
Credentials: none

## Rules   (what must be true, never how)
R1.  WHEN a Scope entry is an existing file in the repository that the gate config's testPaths cover, is not covered by Frozen and is not listed under Edits-tests, THE spec lint SHALL fail and name that file.
R2.  WHEN a Scope entry is a test file that does not exist yet, a file testPaths do not cover, a file covered by Frozen, or a file listed under Edits-tests, THE spec lint SHALL NOT fail because of that entry.
R3.  THE draft prompt SHALL tell the drafting session to list every existing test file it puts in Scope under Edits-tests.

## Edge cases   (input -> expected, each tied to a rule)
E1.  {empty} Edits-tests present but empty, with an existing test file in Scope -> lint fails naming the file   (R1)
E2.  {missing} no Edits-tests line at all, with an existing test file in Scope -> lint fails naming the file   (R1)
E3.  {zero} Scope contains no test files -> no failure from this lint   (R2)
E4.  {non-array} Scope entry is a directory or a glob rather than a file -> not flagged   (R2)

## Checks   (frozen at the run snapshot)
C1  [R1,R2,R3,E1,E2,E3,E4]: node --test v3/test/lint-edits-existing-test.test.js

## Done
node --test v3/test/lint-edits-existing-test.test.js passes, and the rest of the v3 test suite still passes.
