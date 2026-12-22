# RAD v3 (working name; the old acronym is a backronym and may go)
Size: normal   # computed: Scope uses a wildcard (v3/**), so R5 gives normal

Intent: The maintainer wants an agent-delivery workflow where the human types one command, reviews a
spec, reviews the delivered change, lands it, and nothing else. RAD v1 steers the model with waves, per-wave gates,
sub-agents and 13 commands; strong models one-shot the same change with far fewer human
calls (Freehand, arXiv 2612.02442). v3 moves RAD's determinism out of the process and into
the spec: rules, edge cases and frozen checks are approved up front, one model session runs
free against them, and a model-free end gate decides done. "Good" = a typical change costs
the human two touchpoints and under ~10 minutes of attention, with an audit trail intact. The
human is the one serial resource: generation is cheap, review is not. So the factory iterates freely
inside its run, but what reaches the human is bounded by a hard review budget (a cap on reviewable
lines) and a review-queue cap, and arrives with its evidence and its decisions attached.
Work is trunk-based: there are no pull requests. A run happens on a private local branch; the
human's landing command puts one squashed commit on main.

Non-goals:
- Waves, plan documents, per-wave gates, sub-agents, wave hooks. Rejected as nostalgia.
- Auto-approval of normal-size changes. Only `small` skips approval, and size is computed.
- Pull requests and auto-landing. v3 is trunk-based; nothing reaches main except on the human's land command (R22, R39).
- Epics, playbooks, insights dashboards. Not in the first cut of v3; revisit after the first cold run.
- Strip-in-place of the old harness. v3 is built beside it and switched over whole.
- An AI reviewer in the first cut. Revisit with review-minutes data (Q14).
- Auto-splitting an over-budget change into stacked changes. The gate stops; the human re-shapes (R34).
- Parallel runs beyond the review-queue cap (R37). The cap is the concurrency limit.

Scope: v3/**, .claude/commands/rad.md, docs/rad-v3-*.md
Deletes: none
Frozen: v3/test/**
Assumptions: none
Credentials: none
Budget: default   # absent or `default` means the size default (R13)
# `v3/` keeps its name at switchover. Protected paths (v3/, .rad/, .claude/, .codex/, .agents/skills/)
# are NOT edited except by a normal-size spec of their own; v1's harness/ and scripts/ were deleted.
# `.claude/commands/rad.md` was hand-written and unmarked during the build (not a generated file, so
# generated-drift ignores it); the switchover moved it to `.rad/skills/rad/SKILL.md` and regenerated.

## Rules   (what must be true, never how)
Spec and lint
R1.  WHEN the human runs `/rad "<idea>"` THE system SHALL produce a spec file with sections
     Intent, Non-goals, Scope, Rules, Edge cases, Checks, Done, Assumptions (may be "none"),
     without further human input except the single question allowed by R24.
R2.  WHILE drafting a spec THE system SHALL NOT write any file other than the spec and the files
     matched by its `Frozen:` list.
R3.  WHEN a spec is linted THE system SHALL fail unless rule IDs are unique, every rule has at
     least one check, and every check cites at least one existing rule.
R4.  Edge cases MAY carry a category tag: {empty}, {missing}, {zero}, {non-array}. IF a category has
     no tagged edge case and no `N/A {category}: <reason>` line THEN lint SHALL fail naming it.
R5.  THE system SHALL compute size from Scope. Size is `small` only if Scope is an explicit file
     list (no wildcards) of at most 5 files (Frozen files not counted), none of which is a protected path, a package
     manifest or lockfile, a CI workflow, or a schema/config file, AND the spec declares no
     deletions (`Deletes:` empty), no credential exceptions (R14) and no `Edits-tests:` entries
     (R35). Otherwise size is `normal`. IF the declared Size disagrees THEN lint SHALL fail.
R6.  THE static lint stage (R3-R5) SHALL run without executing any check. WHEN static lint passes
     THE executing stage SHALL run each check against the pre-change tree under the credential
     limits of R14, and SHALL fail if any check exits zero, unless the check is marked
     `Baseline: green` with a reason (characterization checks for refactors). Any non-zero exit
     counts as red (known limitation, see Q8).
R29. THE spec SHALL declare a `Frozen:` list (paths or globs) covering every file a check needs: test
     files, helpers and fixtures. IF a check command names a path not covered by `Frozen:` THEN lint
     SHALL fail. Implementation code that the tests import is not frozen.
Approval
R7.  WHEN size is `normal` THE system SHALL NOT start a run until an approval event exists whose
     fingerprint equals the hash of Scope, Deletes, Credentials, Budget, Review budget, Edits-tests,
     Rules, Edge cases, Checks, Frozen and the contents of the Frozen files.
R8.  WHEN size is `small` THE system SHALL start the run without an approval event.
R9.  IF the spec or any Frozen file changes after approval THEN the approval SHALL be invalid.
R27. THE system SHALL NOT start a run, of any size, unless the spec passes both lint stages
     (R3-R6, R29).
R28. WHEN a run starts THE system SHALL record a run snapshot in the run-start event, for both sizes:
     the commit holding the spec and the Frozen files, and the fingerprint of Scope, Deletes, Credentials,
     Budget, Review budget, Edits-tests, Rules, Edge cases, Checks, Frozen and the Frozen files' contents. For
     `normal`, the snapshot fingerprint
     SHALL equal the approved fingerprint (R7). The snapshot, not the approval, is the baseline for
     R15, R17 and R18.
Run
R10. WHEN a run starts THE system SHALL launch exactly one model session on a fresh local branch (never pushed) with a
     tool allowlist of exactly: bash, file read, file edit/write (`rad meter` and `rad blocked` are bash commands).
     No sub-agents, hooks, todo or plan tools, or web tools, and none of the user's, project's or
     plugins' settings, hooks, MCP servers, skills or slash commands. The line: a tool that imposes a
     process is out; a tool that only does work is in.
R11. THE runtime prompt SHALL describe the runtime only (tools, paths, meter), SHALL be at most 250
     words, and SHALL contain none of the banned workflow phrases (list kept in one file; heuristic).
     The prompt is a single version-controlled file; any edit to it is a `normal`-size spec.
R12. WHEN `rad meter` is invoked THE system SHALL print elapsed time, remaining wall-clock, and tokens
     used so far. Dollars are known only after the session ends (Q11) and appear in the report.
R13. IF elapsed time exceeds the run's ceiling THEN the system SHALL terminate the session; IF spend
     exceeds it THEN the adapter's native budget flag SHALL end the session. Either way the system
     stops with a report, keeping the branch; nothing is delivered. The ceiling is per run (retries
     share it). Defaults come from config by size: small $1 / 15 min, normal $3 / 45 min. A spec may
     lower its ceiling (`Budget:`). A `normal` spec may raise it up to the hard cap ($10 / 90 min),
     and the raised value is part of the approved fingerprint. A `small` spec may not raise it.
     Changing defaults or the hard cap means editing config, a protected path, hence a `normal` spec.
     An absent `Budget:` means the size default. Wall-clock is enforced exactly; the dollar ceiling may
     be overshot by at most one turn (observed: a $0.05 cap spent $0.43 in one turn). IF the adapter has
     no native budget flag THEN the run SHALL be refused unless config explicitly selects time-only
     enforcement, which is recorded in the session-start event.
R14. WHILE any step executes repository code in the executing lint stage (R6) or at the end gate THE
     system SHALL run it with no credentials: scrubbed environment (no real HOME, no ssh agent, no gh or
     git credential helpers, no token variables). THE model session SHALL run with the real HOME and
     USER, which its login needs (Q4, Q11), and every other variable scrubbed: no GH_TOKEN or similar,
     no SSH_AUTH_SOCK, git config reduced to nothing, gh pointed at an empty config directory. Git
     push, `gh` and landing happen only in the landing step (R39), which the human starts after the gate
     passes and which never executes repository code (hooks disabled). A spec may declare a named
     credential exception (e.g. a read-only registry token); doing so forces `normal` size and the
     exception is part of the approved fingerprint. The network is open at baseline (known residual
     risk, see Q4).
R30. THE session SHALL have a `rad blocked "<reason>"` command that ends the run at once: it records a
     blocked event with the reason, writes a report, keeps the branch, delivers nothing, and consumes no
     retry. It is the sanctioned exit for a spec the session finds wrong or infeasible.
End gate (model-free)
R15. WHEN the session ends THE system SHALL restore every modified or deleted Frozen file from the
     run snapshot (R28) before running any check.
R16. WHEN the end gate runs THE system SHALL run every check once, in the scrubbed environment of
     R14, and fail if any exits non-zero.
R17. THE end gate SHALL diff against the run snapshot (R28), excluding the spec and Frozen files, and
     SHALL fail if any changed file is outside Scope, any file is deleted that is not in the spec's
     `Deletes:` list, or the diff is empty.
R18. IF by session end a Frozen file was modified or deleted, or a file was added inside the Frozen
     tree, THEN the system SHALL record a tamper event and include it in the delivery evidence (visibility,
     not blocking).
R32. THE end gate SHALL compute reviewable lines as added plus deleted lines in the diff against the
     run snapshot (R28), using rename detection, excluding the spec, the Frozen files, files matched
     by the config's generated-path list (lockfiles, generated and vendored code), and test files the
     model added (reported, not counted). A wholly deleted file counts as one line: the reviewer reads
     the file list, not the content. The generated-path list lives in config, a protected path, so
     editing it is a `normal` spec.
R33. THE system SHALL enforce a review budget on reviewable lines. Defaults come from config by size
     (provisional, see Q12): small 100, normal 400. A spec may lower it (`Review budget:`). A `normal`
     spec may raise it up to the hard cap (1000), and the raised value is part of the approved
     fingerprint. A `small` spec may not raise it. An absent `Review budget:` means the size default.
     The value must be a positive integer.
R34. IF reviewable lines exceed the review budget THEN the end gate SHALL fail with the distinct reason
     `over-review-budget` and R19 applies: the overage and the per-file counts are fed to the same
     session as the retry message (a bounded minimize pass; checks must still pass). OTHERWISE, once
     retries or budget are exhausted, the system SHALL stop with a report listing changed lines per
     file and the rule-to-check matrix, keep the branch, and deliver nothing. It SHALL NOT split the change
     or create any spec itself; the human re-shapes, and the report may be named in the next idea (R25).
R35. WHEN the end gate runs THE system SHALL scan the diff for check-weakening signals: a modified or
     deleted pre-existing test file that is not Frozen, an added skip/only/todo marker, an added
     lint or type suppression, a lowered coverage or lint threshold. The signal list is one file in
     the repo (heuristic). IF a signal is found and the spec's `Edits-tests:` list does not name the
     file THEN the gate SHALL fail (R19 applies); IF it is named THEN the finding goes in the delivery
     evidence (R38). A non-empty `Edits-tests:` forces size `normal` (R5).
R36. IF a retry after a gate failure produces a diff identical to the previous attempt's diff and the
     same set of failing checks THEN the system SHALL stop with a report without consuming further
     retries. Retries are for progress, not repetition.
R19. IF the end gate fails AND retries remain (default 2) AND budget remains THEN the system SHALL
     feed the failing output to the same session and re-run the gate; OTHERWISE stop with a
     report, keep the branch, deliver nothing.
Delivery
R20. WHEN the end gate passes THE system SHALL mark the run delivered: keep the run branch and write
     an evidence file (rule-to-check trace matrix, check results, spend, attempts and tamper events,
     in the order fixed by R38) beside the run's report. Nothing is pushed.
R21. THE system SHALL append approval, run-start, gate-result and landed events to an append-only log per spec.
     Every gate-result event SHALL carry reviewable lines and the cap in force (R32, R33), so
     recalibrating the cap is a query, not a project.
R22. THE system SHALL NOT put a change on main, or push anything, except through R39 on the human's
     explicit land command.
R37. WHEN a run is requested AND the number of delivered runs that are neither landed nor discarded
     is at or above the review-queue cap (config; default 2) THEN the system SHALL refuse to start
     the run and name them. Drafting and approval are not affected. The count is read from the event
     log; IF the log cannot be read THEN the run SHALL be refused (fail closed). The cap is the
     concurrency limit; changing it means editing config, a protected path, hence a `normal` spec.
R38. THE delivery evidence (the evidence file of R20, and the body of the landing commit) SHALL lead with, in this order: intent (from the spec), the session's decision log
     verbatim, check-weakening and tamper findings (R18, R35), reviewable lines against the cap, then
     the rule-to-check trace matrix, results, spend and attempts. The session SHALL write a decision
     log to a run-directory file outside the repository tree, stating what it chose beyond the
     rules and what it ruled out. IF the log is missing or empty THEN the end gate SHALL fail. The
     gate checks structure only; whether the decisions are right is the human's call. A summary never
     replaces the evidence.
R39. WHEN the human runs the land command for a delivered run THE system SHALL squash the run branch
     onto main as exactly one commit whose message body is the delivery evidence (R38) and push it,
     then append a landed event. IF the run is not delivered, or main's tip is not the commit the run
     branched from (or a descendant that leaves the run's diff unchanged), THEN it SHALL refuse and
     change nothing. It SHALL NOT rebase, resolve conflicts, or retry a failed push; the human
     re-runs. Landing is a separate step from the gate and never executes repository code (R14).
Provenance
R23. WHEN a session starts THE system SHALL record the adapter and the exact model in the session-start
     event, and every gate-result event SHALL carry the same pair per attempt. IF the model cannot
     be determined THEN the run SHALL be refused (fail closed). The default model is named
     explicitly in config, never inherited from the CLI default. (v1 recorded the model on 0 of
     224 attempts, which made tier questions unanswerable.)

Drafting
R24. WHEN the idea admits more than one materially different reading THE system SHALL ask the human
     exactly one question (the one whose answer narrows the spec most) and wait; it SHALL NOT ask a
     second question in the same invocation. Every remaining uncertainty is recorded in the spec's
     `Assumptions` section, which the human sees at approval.
R25. WHILE drafting THE session SHALL NOT read completed specs, event logs or reports unless the idea
     names them (completed specs describe past intent and get mistaken for current requirements).
R26. THE drafting phase SHALL have its own ceiling, separate from the run ceiling (provisional default
     $2 / 15 min, no data yet, see Q5). IF it is exceeded THEN the system SHALL stop and save the
     partial spec for the human; it SHALL NOT continue into a run.
R31. WHILE drafting THE session SHALL have a tool allowlist of exactly: file read, file search, and
     file write limited to the paths R2 permits. No bash, web, sub-agent or plan tools, and no
     credentials.

## Edge cases   (input -> expected, each tied to a rule)
E1.  {empty} empty or whitespace-only idea -> usage error, no files written                        (R1)
E2.  {missing} spec missing a section -> lint fails naming the section                                (R3)
E3.  {zero} zero rules, or duplicate rule IDs, or a check citing a nonexistent rule -> lint fails  (R3)
E4.  {empty} empty Scope -> lint fails                                                              (R5)
E5.  declared `small` but Scope has a wildcard, more than 5 files, or any protected path,
     package manifest/lockfile, CI workflow or schema/config file -> lint fails             (R5)
E6.  a new-behavior check that already passes pre-change -> lint fails                      (R6)
E7.  approval exists for an older fingerprint -> run refused                                (R7, R9)
E8.  model edits or deletes a Frozen test or helper -> restored before gate, tamper event recorded (R15, R18)
E9.  model adds tests outside the frozen set -> allowed, reported, not required             (R16)
E10. spend ceiling hit mid-command -> session killed, report written, branch kept, nothing delivered (R13)
E11. retries exhausted -> stop with report, branch kept, nothing delivered               (R19)
E12. checks pass but diff is empty -> gate fails                                            (R17)
E13. a check is flaky -> counted as one run; failure is failure, noted in the report        (R16)
E14. spec declares any deletion -> computed size is `normal`                                (R5)
E15. run deletes a file not in `Deletes:` -> end gate fails, even if all checks pass        (R17)
E16. static lint fails -> no check is executed                                              (R6)
E17. a check that crashes pre-change (e.g. missing import) -> counts as red                 (R6)
E18. runtime prompt is 251 words, or contains a banned phrase -> test fails                 (R11)
E19. session requests a tool outside the allowlist -> denied, not silently granted          (R10)
E20. `small` spec declares a Budget above the small default -> lint fails                   (R13)
E21. `normal` spec declares a Budget above the hard cap -> lint fails                       (R13)
E22. a retry after gate failure continues on the remaining budget, never a fresh one        (R13, R19)
E23. model unresolvable (config empty, CLI reports none) -> run refused, nothing launched    (R23)
E24. a retry or resume uses a different model -> each attempt is tagged with its own model  (R23)
E25. session environment would inherit HOME, GH_TOKEN, SSH_AUTH_SOCK or similar -> stripped (R14)
E26. spec declares a credential exception -> computed size is `normal`                      (R5, R14)
E27. model runs `git push` or `gh` inside the session -> fails for lack of credentials; the
     failure alone is not a gate failure and is noted in the report                         (R14)
E28. ambiguous idea -> exactly one question is asked, the answer is folded into the spec  (R24)
E29. the answer is still ambiguous -> draft anyway, record the assumption, no second question (R24)
E30. unambiguous idea -> no question is asked                                               (R24)
E31. the human never answers -> drafting stays paused; nothing runs and nothing is spent    (R24)
E32. the idea names a completed spec -> drafting may read that spec and no other            (R25)
E33. draft ceiling hit -> partial spec saved, no run started                                (R26)
E34. a check run at the end gate would inherit HOME, GH_TOKEN, SSH_AUTH_SOCK or similar -> stripped,
     so implementation code the tests import cannot reach credentials                       (R14)
E35. a `small` spec that fails lint -> run refused, nothing launched                        (R27)
E36. a `small` run -> the gate restores Frozen files from the run snapshot, no approval needed (R15, R28)
E37. a check command names a path outside `Frozen:` -> lint fails                           (R29)
E38. model adds a helper file inside the Frozen tree -> allowed, reported as a tamper event (R18)
E39. a category has no tagged edge case and no `N/A {category}` line -> lint fails naming it (R4)
E40. the adapter overshoots the dollar ceiling within one turn -> tolerated; no further turn starts (R13)
E41. the adapter has no native budget flag -> run refused, unless config selects time-only
     enforcement, which is recorded in the session-start event                               (R13)
E42. the session calls `rad blocked` -> run ends, blocked event with reason, report, branch kept, nothing delivered (R30)
E43. `rad blocked` after a failed gate attempt -> no further retry is consumed or started   (R19, R30)
E44. drafting requests bash, web or any tool outside its allowlist -> denied                (R31)
E45. {zero} reviewable lines exactly at the budget -> passes; one over -> `over-review-budget`   (R33, R34)
E46. {zero} `Review budget:` is zero, negative, or not an integer -> lint fails                    (R33)
E47. `small` spec declares a Review budget above the small default -> lint fails                  (R33)
E48. `normal` spec declares a Review budget above the hard cap -> lint fails                      (R33)
E49. diff touches only lockfile or generated paths -> zero reviewable lines                       (R32)
E50. a pure rename -> not counted as added plus deleted lines                                     (R32)
E51. a wholly deleted file -> counts as one line                                                  (R32)
E52. over budget with retries remaining -> overage fed back; an under-budget retry goes on to delivery (R34, R19)
E53. over budget after retries or budget are exhausted -> stop, per-file report, branch kept, nothing delivered (R34)
E54. model edits a pre-existing, non-Frozen test not named in `Edits-tests:` -> gate fails        (R35)
E55. model adds a skip/only/todo marker or a lint or type suppression -> gate fails              (R35)
E56. model lowers a coverage or lint threshold -> gate fails                                      (R35)
E57. spec names a file in `Edits-tests:` -> computed size is `normal`; the edit is reported       (R5, R35)
E58. a retry yields a byte-identical diff and the same failing checks -> stop, no further retry  (R36)
E59. delivered, unlanded runs at the queue cap -> run refused, runs named; drafting and approval still work    (R37)
E60. event log unreadable when counting the queue -> run refused, fail closed                    (R37)
E61. {missing} decision log missing or empty -> end gate fails                                    (R38)
E62. weakening or tamper findings present -> they appear above the trace matrix in the delivery evidence (R38)
E63. {missing} land requested for a run that is not delivered (gate failed, blocked, discarded) -> refused, nothing changed (R39)
E64. main moved past the run's base in a way that changes the run's diff -> land refused, nothing changed (R39)
E65. a successful land -> exactly one new commit on main, evidence in its body, one landed event (R39, R21)
N/A {non-array}: specs are markdown parsed into sections, not JSON arrays.

## Checks   (frozen at the run snapshot; the model may add tests, never edit or delete Frozen files)
Test titles carry rule/edge tags, e.g. `test('[R3][E3] lint rejects duplicate rule IDs', ...)`.
C1  [R1,E1]:        node --test --test-name-pattern='\[R1\]' v3/test/
C2  [R2]:           node --test --test-name-pattern='\[R2\]' v3/test/
C3  [R3,R29,E2,E3,E37]: node --test --test-name-pattern='\[R3\]|\[R29\]' v3/test/
C4  [R4,E39]:       node --test --test-name-pattern='\[R4\]' v3/test/
C5  [R5,E4,E5,E14]: node --test --test-name-pattern='\[R5\]' v3/test/
C6  [R6,E6,E16,E17]: node --test --test-name-pattern='\[R6\]' v3/test/
C7  [R7,R8,R9,R27,R28,E7,E35,E36]: node --test --test-name-pattern='\[R7\]|\[R8\]|\[R9\]|\[R27\]|\[R28\]' v3/test/
C8  [R10,R11,E18,E19]: node --test --test-name-pattern='\[R10\]|\[R11\]' v3/test/
C9  [R12,R13,E10,E20,E21,E22,E40,E41]: node --test --test-name-pattern='\[R12\]|\[R13\]' v3/test/
C10 [R14,E25,E26,E27,E34]: node --test --test-name-pattern='\[R14\]' v3/test/
C11 [R15,R18,E8,E38]:   node --test --test-name-pattern='\[R15\]|\[R18\]' v3/test/
C12 [R16,R17,E9,E12,E13,E15]: node --test --test-name-pattern='\[R16\]|\[R17\]' v3/test/
C13 [R19,R30,E11,E42,E43]: node --test --test-name-pattern='\[R19\]|\[R30\]' v3/test/
C14 [R20,R21,R22]:  node --test --test-name-pattern='\[R20\]|\[R21\]|\[R22\]' v3/test/
C16 [R23,E23,E24]: node --test --test-name-pattern='\[R23\]' v3/test/
C17 [R24,R25,R26,R31,E28,E29,E30,E31,E32,E33,E44]: node --test --test-name-pattern='\[R24\]|\[R25\]|\[R26\]|\[R31\]' v3/test/
C18 [R32,R33,E45,E46,E47,E48,E49,E50,E51]: node --test --test-name-pattern='\[R32\]|\[R33\]' v3/test/
C19 [R34,R36,E52,E53,E58]: node --test --test-name-pattern='\[R34\]|\[R36\]' v3/test/
C20 [R35,E54,E55,E56,E57]: node --test --test-name-pattern='\[R35\]' v3/test/
C21 [R37,E59,E60]: node --test --test-name-pattern='\[R37\]' v3/test/
C22 [R38,E61,E62]: node --test --test-name-pattern='\[R38\]' v3/test/
C23 [R39,E63,E64,E65]: node --test --test-name-pattern='\[R39\]' v3/test/

## Done
All checks pass. Scope clean. No frozen file modified. This PRD lints clean under v3's own lint.

## Build order   (each step is independently useful; first two work on v1 output today)
M1. Spec format + lint (R3-R6, R29) plus the scrubbed-environment helper (R14) that the executing
    stage needs. Mostly pure functions, test-first. Dogfood: lint this file.
M2. End gate as a standalone command (R15-R18, R32-R35), runnable against any branch, including v1
    deliveries. The review budget and weakening scan are pure functions of a diff: first to dogfood,
    and the quickest way to measure how many v1 deliveries would have been over budget (Q12).
M3. Approval, run snapshot + fingerprint, ported minimally from harness/events.js (R7-R9, R21, R27, R28).
M4. Runner, in three specs. The spike is DONE (Q11). M4a: session launcher (adapter flags, scrubbed env,
    ceilings, stream parsing, run workspace, session-end event; R10, R13, R14, R23). M4b: runtime prompt,
    `rad meter`, `rad blocked`, decision log (R11, R12, R30, R38). M4c: gate loop (retries, gate-result
    events, no-progress stop; R19, R21, R36, R38's gate half) in M4c-1, and the review queue (cap, listing, discard;
    R37) in M4c-2. A `rad-gate --run` was dropped: no rule needs it.
M5. `/rad` command, draft step, delivery evidence with decision log, land command (R1, R2, R20, R22, R24-R26, R31, R38, R39). First
    cold run: v3 builds something not yet built, from a one-line idea, on a normal-size spec.
Then: switchover specs (protected paths; normal size) delete v1 in slices. `v3/` keeps its name.

## Technical notes
Node with node:test and no new dependencies (AGENTS.md: never assume a library). Plain git; no
host CLI is needed. Headless model session (v1 already proves headless deliver works anywhere). Keep from v1:
approval event + fingerprint, check-scope matcher, evidence generator, provenance, config.
Audit for deletion at switchover: waves/plan-tasks/plan-status, stop matrix, hook runner,
orchestrator and mapper agents, most commands and skills. This list is a hypothesis, not read in full.

## Open questions
Q1. Command name (`/rad` is a placeholder).
Q2. DECIDED: launch frontier-only, no scaffolded mode (Freehand: weaker models still win with presets,
    but v1 history has no tier signal: 0 of 224 attempts recorded a model, only adapter "command").
    PLANNED EVAL (replaces #349): same N specs on two models, compare end-gate pass rate and spend.
    The end gate is the scorer. BASELINE to match or beat, from v1 scaffolding on one untagged
    model: 88.4% first-attempt wave success (168/190), 97.4% eventual (185/190).
Q3. DECIDED: v1 drafts checks in the same session as the spec (shown to the human at approval for
    `normal`; red-first and review at landing are the defenses for `small`). PLANNED EXPERIMENT: A/B independent
    check drafting (fresh session sees rules and edge cases only) inside the restarted review-minutes
    trial; measure holes found in review, and rule ambiguity (checks that disagree with the rules' intent).
Q4. DECIDED (#244, amended 2026-12-14 after the M4 spike): the first cut of v3 runs the session with scrubbed
    git, gh and ssh credentials but the REAL HOME, because the model login does not work without it (a
    throwaway HOME gives 'Not logged in'; env -i without USER fails too, USER is required on macOS);
    the
    harness owns push (the land command). The maintainer's deliveries need no mid-session credentials.
    DEFERRED hardening behind the same interface: an OS sandbox (container, or sandbox-exec, which
    Apple has deprecated) for filesystem reads and network policy. RESIDUAL RISK until then: the
    session shares the machine's filesystem and has open network, so it can read other local files and
    send data out. With the real HOME it can also read ~/.ssh, ~/.config/gh and other dotfiles; scrubbing
    stops the tools using them automatically, not the model reading them. A dedicated inference-only token
    (`claude setup-token`, CLAUDE_CODE_OAUTH_TOKEN) is the hardening path. Revisit before running on repos
    or machines holding secrets.
Q5. STARTER VALUES SET (2026-12-07), recalibrate after the first five real runs. Basis: v1 event
    history, 36 features with usage (deliver phase only): cost p50 $1.07 / p95 $2.91 / max $3.07;
    1-wave p75 $0.62 and 2.1 min; 2+ wave p95 72 min, max 97 min; features needing a retry cost a
    median $2.17 vs $0.67 without; failed attempts are 21.6% of spend. Ceilings are runaway detectors
    at ~3x the worst observed in class. NO DATA YET for the draft phase (research and spec drafting
    were not metered in v1): R1 needs its own ceiling once measured. Retry default stays 2.
    Record spend, minutes and attempts per run from run one so recalibration is a query, not a project.
    RECALIBRATED (2026-12-22): from v3's own runs, 2026-12-14 to 2026-12-21. The dearest delivered
    small run cost $0.09 and the longest session took 4.2 min; the dearest normal session cost $0.25
    and the longest took 8.6 min. The largest delivery was 240 reviewable lines. 15 drafts cost $0.06
    to $0.59 (median $0.22) and took 0.3 to 3.0 min. New ceilings: small $1 / 15 min, normal $3 / 45
    min, hard cap $10 / 90 min. Normal is set above three times the worst cost ($0.75) because no
    delivery has yet come near the 400-line budget; revisit after the first deliveries over 240 lines.
    Sessions that ended blocked report no cost, so they are missing from the cost figures. The draft
    ceiling ($2 / 15 min), the retry count and the queue cap are unchanged.
Q6. Provider parity (Codex, others) at launch or later.
Q7. Do playbooks survive as spec starters? (#231)
Q8. Red-first accepts crash-as-red. Hardening path: require assertion failures (needs stubs from the
    draft step and runner-specific parsing), later mutation-lite. Revisit after the first five runs.
Q9. Which model is the v3 default? Must be named in config (R23). ANSWERED by the M4 spike: `--allowedTools` is a permission list, not a tool set. `--tools` sets the
    exact built-in tools and `--restricted` drops user, project and local settings; together they give
    exactly the R10 tools (verified: init lists only Bash, Edit, Read, Write).
Q10. Lint checks structure, not quality: a thin idea can yield a thin spec that passes lint with trivial
    rules. Defenses are the human at approval (`normal`), red-first and review at landing (`small`), and the
    Assumptions section. R24's "ambiguous" is a model judgement, so its checks assert structure only
    (question count <= 1, Assumptions present, no auto-continue). Measure via review-minutes and the Q3 A/B.
Q11. ANSWERED (M4 spike, claude 2.1.346, 2026-12-14): per-turn DOLLARS are not observable. stream-json assistant
     messages carry token counts only; `total_cost_usd` and per-model `costUSD` appear in the final `result`
     event. The CLI has a native `--max-budget-usd`, which ends the run with `subtype: error_max_budget_usd`
     and a cost; it checks after a turn, so a turn can overshoot. The model is reported on `init` and on
     every assistant message. Failures are `is_error: true`, and an auth failure arrives with
     `subtype: success`, so the exit code and `is_error` both matter. stdin must be redirected (`</dev/null`).
     A minimal restricted session costs about $0.001-0.015. An unrestricted session loaded the maintainer's
     hooks, MCP servers and CLAUDE.md: 106k tokens, $0.43 in the first turn. Hence R10, R12, R13.
     RESUME (M4c spike, 2026-12-14): `claude -p <follow-up> --resume <session_id>` with the same flags works
     from a fresh process in the same working directory. The session id is on the `init` event and on `result`;
     the model remembers the earlier turns, the restricted tool set carries over, and nearly everything is a
     cache read (a resumed turn cost about $0.001-0.007). It needs persistence: `--no-session-persistence`,
     which M4a passes, must be dropped, and the transcript is then written under ~/.claude/projects/<cwd slug>/.
     `total_cost_usd` is CUMULATIVE for the session across resumes; `num_turns` is per invocation; and
     `--max-budget-usd` is PER INVOCATION (a resume capped below the session's spend so far still ran). So
     retries share one ceiling only if the launcher passes the remaining budget (ceiling minus the cumulative
     cost so far) to each resume, and sums wall-clock itself. A killed invocation reports no cost, so retries
     can follow only a session that ended with a result.
Q12. Review-budget numbers are provisional: small 100, normal 400, hard cap 1000 reviewable lines.
     Basis: Google's review guide (100 usually reasonable, 1000 usually too large; reviewers may reject
     a change for size alone), the Cisco/SmartBear study (defect finding drops past 200-400 lines),
     and Faros data (agent PRs run ~51% larger by default; zero-review merges up 31%). No published
     factory hard-gates diff size; Stripe and Spotify cap the loop instead (CI rounds, turns, retries).
     Calibrate from the review-minutes ledger (minutes per hundred reviewable lines) and from M2's
     backtest over v1 deliveries.
     BACKTEST (M2, `rad-gate budget main~50..main`, 2026-12-11; v1 squash commits, 32 of 50 are
     `Deliver:`): all 50 commits: median 369 reviewable lines, p90 936, max 1341; 24 over 400, 3 over
     1000. Excluding v1's own `.agents/` artifacts (plans, state, logs), which v3 changes will not carry:
     median 212, p90 690, max 1055; 15 over 400, 2 over 1000; the 32 deliveries alone: median 373,
     p90 704, max 1055, 15 over 400, 2 over 1000. So 400 is roughly v1's median delivery and 1000
     would have passed all but two; a 400 default is a real tightening, not a rubber stamp, and the
     hard cap of 1000 is not too tight to ever use. Not yet known: minutes per hundred lines. Known pressure: the switchover spec deletes v1; R32 counts a wholly
     deleted file as one line, which may be enough.
     KEPT (2026-12-22): the numbers stay at small 100, normal 400, hard cap 1000. Delivered line counts
     show what the model wrote, not how long a human needs to read it. The missing input is still
     minutes per hundred lines, from the review-minutes trial.
Q13. Mechanical-transformation exemption: a spec could declare a codemod script, and the gate re-runs
     it on the snapshot and exempts the diff from the cap if the output is byte-identical (Spotify's
     deterministic maintenance PRs are the precedent). Not in the first cut; revisit when a real
     over-budget case is mechanical.
Q14. AI reviewer: deferred (Non-goals). Osmani argues for one as a sensor, never a verdict, and finds
     different tools flag different lines (93% of flagged locations were caught by exactly one of four
     tools); against that, vendor-independent data shows no quality gain and DocSpring reports noisy
     niche findings. If added after review-minutes data exists: different model family from the
     builder, non-blocking, findings anchor-checked against the diff, capped at the top three.
Q15. Loop length: Horthy's rule of thumb is that an agent holds the thread for 3-10 steps and degrades
     past ~20, which sits against "one session". Watch it through turns-per-run and R36 stops; slicing
     by the review budget bounds the work per run.
Q16. Learning from outcomes: the decision log (R38) records intent; nothing is auto-promoted into
     playbooks or prompts (Q7). AMS found only 22% of "winning" harness edits survived re-evaluation;
     a lesson needs a re-run or counterfactual before it is promoted.
Q17. Declared risk: size is computed from Scope, but blast radius (Osmani's three questions: how
     fast would we know we are wrong, how cleanly can we undo it, what proves we are right) is not a
     spec field. Consider an optional `Undo:` line once there is a real case.
Q18. `Edits-tests:` doubles as the declared-exception list for any file the weakening scan would flag
     legitimately, not only tests. Found by running the M2 gate on its own delivery: the signal-pattern
     file contains the strings it scans for. The exception is explicit, forces `normal` size and is part
     of the approved fingerprint, which is the point; the name is misleading. Consider renaming the field
     (`Weakens:`) at the switchover.
Q19. Trunk safety. With no PR, nothing runs between the gate and main except what the land command
     runs. Today CI triggers only on `pull_request`, so a push to main runs no checks. Needs: a push
     trigger (PR-base-dependent v1 jobs gated to PRs) and a decision on whether `land` runs the
     repo's CI lints locally before pushing. A bad landing is undone by `git revert`, the human's call.
     DECIDED (M5b): `land` does not run the repo's CI lints. They are repository code, which landing must never
     run (R14). CI runs on every push to main, and the human reverts a bad landing. The CI push trigger shipped
     with M3.
Q20. Model-driven sub-agents. R10 removes the Agent tool, so a run session cannot delegate. Removing
     harness-run orchestration (waves, named agents) was the point of v3; taking away the model's own
     ability to delegate is a separate choice. Congdon ("Agent Teams, Not (Just) Software Factories",
     2026-12-19) argues that current models are trained to manage sub-agents, and that a harness that
     forbids it gives up capability with each new model generation. Against that: a 100-400 line run
     gains little from delegation, sub-agents cost money, and a session that delegates is harder to
     meter and to reason about when it stops. Revisit after the first cold runs. A test would be to
     allow the Agent tool on `normal` runs only and compare cost, turns and gate pass rate. The end gate
     checks the result whatever the session does inside, so this changes cost, not safety.
