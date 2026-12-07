# RAD v2 (working name; the old acronym is a backronym and may go)
Size: normal   # >5 files; also the build tree is greenfield beside harness/

Intent: Sean wants an agent-delivery workflow where the human types one command, reviews a
spec, reviews a PR, and nothing else. RAD v1 steers the model with waves, per-wave gates,
sub-agents and 13 commands; strong models one-shot the same change with far fewer human
calls (Freehand, arXiv 2612.02442). v2 moves RAD's determinism out of the process and into
the spec: rules, edge cases and frozen checks are approved up front, one model session runs
free against them, and a model-free end gate decides done. "Good" = a typical change costs
the human two touchpoints and under ~10 minutes of attention, with an audit trail intact.

Non-goals:
- Waves, plan documents, per-wave gates, sub-agents, wave hooks. Rejected as nostalgia.
- Auto-approval of normal-size changes. Only `small` skips approval, and size is computed.
- Auto-merge. The human merges.
- Epics, playbooks, insights dashboards. Not in v1 of v2; revisit after the first cold run.
- Strip-in-place of the old harness. v2 is built beside it and switched over whole.

Scope: v2/**, .claude/commands/rad.md, docs/rad-v2-*.md
Deletes: none
# `v2/` is a working directory name, renamed at switchover. Protected paths (harness/, .rad/,
# scripts/) are NOT edited until the switchover plan, which is its own approved spec.

## Rules   (what must be true, never how)
Spec and lint
R1.  WHEN the human runs `/rad "<idea>"` THE system SHALL produce a spec file with sections
     Intent, Non-goals, Scope, Rules, Edge cases, Checks, Done, without further human input.
R2.  WHILE drafting a spec THE system SHALL NOT write any file other than the spec and the check
     files the spec lists under Checks.
R3.  WHEN a spec is linted THE system SHALL fail unless rule IDs are unique, every rule has at
     least one check, and every check cites at least one existing rule.
R4.  IF an edge-case category (empty, missing, zero/negative, non-array) is neither covered nor
     marked `N/A: <reason>` THEN lint SHALL fail naming the category.
R5.  THE system SHALL compute size from Scope. Size is `small` only if Scope is an explicit file
     list (no wildcards) of at most 5 files, none of which is a protected path, a package
     manifest or lockfile, a CI workflow, or a schema/config file, AND the spec declares no
     deletions (`Deletes:` empty). Otherwise size is `normal`. IF the declared Size disagrees
     THEN lint SHALL fail.
R6.  THE static lint stage (R3-R5) SHALL run without executing any check. WHEN static lint passes
     THE executing stage SHALL run each check against the pre-change tree under the credential
     limits of R14, and SHALL fail if any check exits zero, unless the check is marked
     `Baseline: green` with a reason (characterization checks for refactors). Any non-zero exit
     counts as red (known limitation, see Q8).
Approval
R7.  WHEN size is `normal` THE system SHALL NOT start a run until an approval event exists whose
     fingerprint equals the hash of Scope, Rules, Edge cases, Checks and the frozen check files.
R8.  WHEN size is `small` THE system SHALL start the run without an approval event.
R9.  IF the spec or any frozen check file changes after approval THEN the approval SHALL be invalid.
Run
R10. WHEN a run starts THE system SHALL launch exactly one model session on a fresh branch with
     bash, the spec, and `rad meter`, and no other tools, hooks or sub-agents.
R11. THE runtime prompt SHALL describe the runtime only (tools, paths, meter) in at most 250 words
     and SHALL NOT contain workflow steps or behavioral rules.
R12. WHEN `rad meter` is invoked THE system SHALL print elapsed time, spend, and remaining budget.
R13. IF elapsed time or spend exceeds its ceiling THEN the system SHALL terminate the session and
     stop with a report; no PR is opened.
R14. WHILE a run is in progress THE session SHALL have only the credentials the spec declares.
End gate (model-free)
R15. WHEN the session ends THE system SHALL restore frozen check files from the approved commit
     before running any check.
R16. WHEN the end gate runs THE system SHALL run every frozen check once and fail if any exits non-zero.
R17. THE end gate SHALL fail if any changed file is outside Scope, any file is deleted that is
     not in the spec's `Deletes:` list, or the diff is empty.
R18. IF a frozen file differed from the approved version at session end THEN the system SHALL
     record a tamper event and include it in the PR body (visibility, not blocking).
R19. IF the end gate fails AND retries remain (default 2) AND budget remains THEN the system SHALL
     feed the failing output to the same session and re-run the gate; OTHERWISE stop with a
     report, keep the branch, open no PR.
Delivery
R20. WHEN the end gate passes THE system SHALL open a PR whose body has the rule-to-check trace
     matrix, check results, spend, attempts and tamper events.
R21. THE system SHALL append approval, run-start and gate-result events to an append-only log per spec.
R22. THE system SHALL NOT merge a PR.

## Edge cases   (input -> expected, each tied to a rule)
E1.  empty or whitespace-only idea -> usage error, no files written                        (R1)
E2.  spec missing a section -> lint fails naming the section                                (R3)
E3.  zero rules, or duplicate rule IDs, or a check citing a nonexistent rule -> lint fails  (R3)
E4.  empty Scope -> lint fails                                                              (R5)
E5.  declared `small` but Scope has a wildcard, more than 5 files, or any protected path,
     package manifest/lockfile, CI workflow or schema/config file -> lint fails             (R5)
E14. spec declares any deletion -> computed size is `normal`                                (R5)
E15. run deletes a file not in `Deletes:` -> end gate fails, even if all checks pass        (R17)
E6.  a new-behavior check that already passes pre-change -> lint fails                      (R6)
E16. static lint fails -> no check is executed                                              (R6)
E17. a check that crashes pre-change (e.g. missing import) -> counts as red                 (R6)
E7.  approval exists for an older fingerprint -> run refused                                (R7, R9)
E8.  model edits or deletes a frozen test -> restored before gate, tamper event recorded    (R15, R18)
E9.  model adds tests outside the frozen set -> allowed, reported, not required             (R16)
E10. spend ceiling hit mid-command -> session killed, report written, no PR                 (R13)
E11. retries exhausted -> stop with report, branch kept, no PR                              (R19)
E12. checks pass but diff is empty -> gate fails                                            (R17)
E13. a check is flaky -> counted as one run; failure is failure, noted in the report        (R16)
N/A: non-array input - specs are markdown parsed into sections, not JSON arrays.

## Checks   (frozen at approval; the model may add tests, never edit or delete these)
Test titles carry rule/edge tags, e.g. `test('[R3][E3] lint rejects duplicate rule IDs', ...)`.
C1  [R1,E1]:        node --test --test-name-pattern='\[R1\]' v2/test/
C2  [R2]:           node --test --test-name-pattern='\[R2\]' v2/test/
C3  [R3,E2,E3]:     node --test --test-name-pattern='\[R3\]' v2/test/
C4  [R4]:           node --test --test-name-pattern='\[R4\]' v2/test/
C5  [R5,E4,E5,E14]: node --test --test-name-pattern='\[R5\]' v2/test/
C6  [R6,E6,E16,E17]: node --test --test-name-pattern='\[R6\]' v2/test/
C7  [R7,R8,R9,E7]:  node --test --test-name-pattern='\[R7\]|\[R8\]|\[R9\]' v2/test/
C8  [R10,R11]:      node --test --test-name-pattern='\[R10\]|\[R11\]' v2/test/
C9  [R12,R13,E10]:  node --test --test-name-pattern='\[R12\]|\[R13\]' v2/test/
C10 [R14]:          node --test --test-name-pattern='\[R14\]' v2/test/
C11 [R15,R18,E8]:   node --test --test-name-pattern='\[R15\]|\[R18\]' v2/test/
C12 [R16,R17,E9,E12,E13,E15]: node --test --test-name-pattern='\[R16\]|\[R17\]' v2/test/
C13 [R19,E11]:      node --test --test-name-pattern='\[R19\]' v2/test/
C14 [R20,R21,R22]:  node --test --test-name-pattern='\[R20\]|\[R21\]|\[R22\]' v2/test/
C15 [all]:          v2/bin/rad-lint docs/rad-v2-prd.md   # this spec must pass its own lint

## Done
All checks pass. Scope clean. No frozen file modified. This PRD lints clean under v2's own lint.

## Build order   (each step is independently useful; first two work on v1 output today)
M1. Spec format + lint (R3-R6). Pure functions, test-first. Dogfood: lint this file.
M2. End gate as a standalone command (R15-R18), runnable against any branch, including v1 deliveries.
M3. Approval + fingerprint, ported minimally from harness/events.js (R7-R9, R21).
M4. Runner: prompt, meter, ceilings, retry loop, credential scoping (R10-R14, R19).
M5. `/rad` command, draft step, PR body (R1, R2, R20, R22). First cold run: v2 builds something
    not yet built, from a one-line idea, on a normal-size spec.
Then: switchover spec (protected paths; normal size) deletes v1 and renames v2/.

## Technical notes
Node with node:test and no new dependencies (AGENTS.md: never assume a library). Plain git and
`gh`. Headless model session (v1 already proves headless deliver works anywhere). Keep from v1:
approval event + fingerprint, check-scope matcher, PR-body generator, provenance, config.
Audit for deletion at switchover: waves/plan-tasks/plan-status, stop matrix, hook runner,
orchestrator and mapper agents, most commands and skills. This list is a hypothesis, not read in full.

## Open questions
Q1. Command name (`/rad` is a placeholder).
Q2. Which model tiers run deliver? Freehand: weaker models still win with presets. Do we need a
    scaffolded mode, and is the eval ("freehand vs scaffolded per tier") worth running? (supersedes #349)
Q3. DECIDED: v1 drafts checks in the same session as the spec (shown to the human at approval for
    `normal`; red-first and PR review are the defenses for `small`). PLANNED EXPERIMENT: A/B independent
    check drafting (fresh session sees rules and edge cases only) inside the restarted review-minutes
    trial; measure holes found in review, and rule ambiguity (checks that disagree with the rules' intent).
Q4. Credential scoping mechanism for unattended runs (#244).
Q5. Retry default (2) and budget ceilings: calibrate on the first five real runs.
Q6. Provider parity (Codex, others) at launch or later.
Q7. Do playbooks survive as spec starters? (#231)
Q8. Red-first accepts crash-as-red. Hardening path: require assertion failures (needs stubs from the
    draft step and runner-specific parsing), later mutation-lite. Revisit after the first five runs.
