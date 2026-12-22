# Switchover 3 of 4: rewrite the entry docs for v3
Intent: README.md, AGENTS.md and CLAUDE.md are what a person or an agent reads first, and they still describe RAD v1, whose code is gone. Good means someone new to the repository learns from them what RAD v3 is, how a change goes from idea to main, and which conventions hold here, in a few minutes and without meeting a command, path or concept that no longer exists. Slice 4 then deletes v1's records and its remaining docs.
Non-goals:
- This will not delete anything under docs/ or .agents/; slice 4 does.
- This will not change any code, configuration or skill.
- This will not repeat the install guide or the PRD in the README; it links to them.
Scope: README.md, AGENTS.md, CLAUDE.md, INSTALL.md, UPGRADE.md, docs/rad-v3-install.md, docs/rad-v3-prd.md
Deletes: INSTALL.md, UPGRADE.md
Frozen: v3/test/entry-docs.test.js
Budget: default
Review budget: 700
Edits-tests: none
Assumptions:
- INSTALL.md and UPGRADE.md describe only v1 and are replaced by docs/rad-v3-install.md, whose note about them goes too.
- README.md keeps its logo, its License section and its credit to Dex Horthy, adds the Freehand paper (arXiv 2612.02442) as the source of v3's approach, and drops the credits for the wave and loop patterns v3 no longer uses. It says in one line that v1 is at the git tag rad-v1-final.
- README.md covers, in this order: what RAD is, how a change flows (draft, approve, start, run, land), what the end gate checks, the limits a human sets (review budget, run ceilings, review queue), installing into another repository, where things are, credits, license. Facts come from docs/rad-v3-prd.md, docs/rad-v3-install.md, v3/run.config.json and v3/gate.config.json, not from memory.
- README.md says that landing pushes one squashed commit to main, that there are no pull requests, and that small specs need no approval while normal ones do.
- AGENTS.md keeps its four coding conventions in substance: a test in the same commit, intent-revealing names and named constants, never swallow errors, edge cases named before implementation. References to v1 scripts in them go. It keeps the rules against committing secrets and against assuming a library exists.
- AGENTS.md states the facts an agent needs here: Node with node:test and no dependencies; the test command; the layout of v3/; that the two /rad skill copies are kept by hand and must match .rad/skills/rad/SKILL.md; that v3/ is a protected path; that approving and landing are the human's steps; that a red snapshot commit is never pushed. No empty template sections stay.
- CLAUDE.md is only the @AGENTS.md import and at most a few lines specific to Claude Code.
- In the PRD, only the statements about the switchover change: v3/ keeps its name, v1 was deleted in slices, and the protected paths no longer include harness/ and scripts/. Rules, checks and the history in the open questions stay as they are.
Credentials: none

## Rules
R1.  THE README SHALL name every step of a change (`/rad`, rad-run approve, start, run and land), the rad-v1-final tag, and link to the install guide and the PRD.
R2.  THE README, AGENTS.md and CLAUDE.md SHALL NOT mention a command, script or concept that exists only in v1.
R3.  WHEN one of these documents links to or names a file of this repository THE file SHALL exist.
R4.  AGENTS.md SHALL give the test command and the rules for this repository, with no empty section, in at most 100 lines, and CLAUDE.md SHALL import it in at most 20 lines.
R5.  THE v1 install and upgrade guides SHALL be gone, and the v3 install guide SHALL not mention them.
R6.  THE PRD SHALL say that v3/ keeps its name, and SHALL NOT say it is renamed.

## Edge cases
E1.  {empty} an AGENTS.md section with a heading and nothing under it -> the check fails   (R4)
E2.  {missing} a link to a file that does not exist -> the check fails, naming the link   (R3)
N/A {zero}: nothing here takes a count.
N/A {non-array}: nothing here takes a list.

## Checks
C1  [R1]: node --test --test-name-pattern="\[R1\]" v3/test/entry-docs.test.js
C2  [R2]: node --test --test-name-pattern="\[R2\]" v3/test/entry-docs.test.js
C3  [R3,E2]: node --test --test-name-pattern="\[R3\]" v3/test/entry-docs.test.js
C4  [R4,E1]: node --test --test-name-pattern="\[R4\]" v3/test/entry-docs.test.js
C5  [R5]: node --test --test-name-pattern="\[R5\]" v3/test/entry-docs.test.js
C6  [R6]: node --test --test-name-pattern="\[R6\]" v3/test/entry-docs.test.js

## Done
All checks pass, the whole of v3/test/ passes, and the README reads as a description of v3 to someone who has never seen v1.
