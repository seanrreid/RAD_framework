Intent: <one paragraph: who wants what, and what "good" looks like>
Non-goals:
- <what this change must not do>

Scope: path/to/file-a.js, path/to/file-b.js
Deletes: none
Frozen: path/to/tests/**
Budget: default
Review budget: default
Edits-tests: none
Assumptions: none
Credentials: none

## Rules   (what must be true, never how)
R1.  WHEN <trigger> THE system SHALL <behaviour>.
R2.  IF <bad condition> THEN THE system SHALL <response>.

## Edge cases   (input -> expected, each tied to a rule)
E1.  {empty} empty input -> <expected>                         (R1)
E2.  {missing} missing field -> <expected>                     (R1)
E3.  {zero} zero items -> <expected>                           (R2)
N/A {non-array}: <reason this category does not apply>

## Checks   (frozen at the run snapshot)
C1  [R1,E1,E2]: node --test --test-name-pattern='\[R1\]' path/to/tests/
C2  [R2,E3]:    node --test --test-name-pattern='\[R2\]' path/to/tests/

## Done
All checks pass. Scope clean. No frozen file modified.
