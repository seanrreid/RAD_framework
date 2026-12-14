# <short title>
Intent: <what the maintainer wants and why; what "good" means>
Non-goals:
- <what this will not do>
Scope: <paths the change may touch, e.g. src/thing.js or src/**>
Deletes: none
Frozen: <test files, helpers and fixtures the checks need, e.g. test/thing.test.js>
Budget: default
Assumptions:
- <each decision you made where the idea was silent>
Credentials: none

## Rules   (what must be true, never how)
R1.  <WHEN ... THE system SHALL ...>

## Edge cases   (input -> expected, each tied to a rule)
E1.  {empty} <input -> expected>   (R1)
E2.  {missing} <input -> expected>   (R1)
E3.  {zero} <input -> expected>   (R1)
E4.  {non-array} <input -> expected>   (R1)

## Checks   (frozen at the run snapshot)
C1  [R1,E1,E2,E3,E4]: <one shell command, no backticks, that fails now and passes when the rules hold>

## Done
<how the maintainer will know it is finished>
