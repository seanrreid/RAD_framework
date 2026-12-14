# RAD v3 M5c: rad-run draft
Size: normal   # computed: Scope uses a wildcard (v3/src/**)

Intent: The maintainer wants to type one line of idea and get back a spec and its failing tests to review (PRD R1,
R2, R24-R26, R31). This milestone builds the deterministic half of `/rad`: `rad-run draft` runs one model session in
a throwaway clone with only read, search and write tools, lets it ask at most one question, and then, in code rather
than trust, checks that the session wrote nothing but the spec and its own frozen test files before copying them into
the repository for review. It never approves, starts, commits or pushes anything. "Good" = a one-line idea becomes a
spec plus red tests sitting uncommitted in the working tree, the model physically cannot have changed anything else
that reaches the repository, the single question and its answer work across two invocations, and a stopped or
out-of-bounds draft saves what is safe and starts nothing.

Non-goals:
- The `/rad` slash command file itself (`.claude/commands/rad.md`). `.claude/` is a protected path, so it is written
  by hand after this milestone; it only calls `rad-run draft` and relays the question and the result.
- Approving, starting or running the drafted spec, and the first cold run. The human reads the draft first.
- The executing lint stage on the draft. `rad-run start` already runs it (M3); drafting runs the static lint only.
- Independent check drafting (PRD Q3 experiment), spec quality scoring (Q10), cleaning up draft directories.
- Any edit to harness/, scripts/, .rad/ or .claude/.

Scope: v3/src/**, v3/bin/rad-run, v3/prompt/**, v3/run.config.json
Deletes: none
Frozen: v3/test/**
Budget: default
Assumptions:
- Module names, function signatures and JSON shapes are fixed by the frozen tests in v3/test/, which are the
  contract; the Rules describe behaviour, the tests pin the names. Tests use the fake `claude` (per-invocation
  scenarios, file writes, scripted result text), and one real session for the Done check.
- The draft session reuses the run machinery: same session environment scrub (real HOME and USER, nothing else),
  same native budget flag and wall-clock kill, same stream reading. It has no meter, decision log or `rad` command.
- The default spec path is `docs/specs/<slug>.md`, where the slug is the first six words of the idea, lowercased,
  with every run of characters other than letters and digits turned into one `-`; `--spec` overrides it.
- A model that wants to ask its one question ends its reply with a first line `QUESTION: <text>` and writes no
  files; anything else is a finished draft. The question protocol lives in the prompt file.
- "Completed spec" means a spec path that has an event log in this repository (M3), whatever its state.
- The shipped draft ceiling is the provisional $2 / 15 minutes of PRD R26 (Q5); changing it is a config edit.
Credentials: none

## Rules   (what must be true, never how)
The command
R1.  WHEN `v3/bin/rad-run draft --idea <text> [--spec <path>] [--config <file>]` runs THE command SHALL start one
     model session for the idea. IF the idea is empty or only whitespace, or `--idea` is missing, THEN it SHALL fail
     with a usage error (exit 2), start nothing, spend nothing and write nothing.
R2.  IF the spec path (or any frozen file the finished draft would write) already exists in the repository THEN the
     command SHALL refuse `exists`, naming it, and copy nothing. A path outside the repository or inside `.git` SHALL
     be a usage error.
The session
R3.  THE session SHALL run in a fresh clone of the repository's HEAD under the runner's `runsRoot`, never in the
     repository itself, with exactly the tools Read, Glob, Grep and Write, no Bash, no web, no MCP, no sub-agents
     and no slash commands, the model named in config, the run session's environment scrub (no credentials), and
     the draft ceiling (R10) enforced with the native budget flag and a wall-clock kill.
R4.  THE clone SHALL omit the spec file of every completed spec (R25 of the PRD) unless the idea names that
     path. Nothing from the repository's event logs, reports or untracked files is present in it.
R5.  THE session's prompt SHALL be a shipped file plus the spec template, containing the idea, the spec path, the
     rule that a spec's `Frozen:` list must cover every test file it needs, that the tests must be red before the
     change, that at most one question may be asked, and how to ask it. It SHALL contain no other repository text.
The question
R6.  WHEN the session's final reply starts with `QUESTION:` THE command SHALL print status `question` with the
     question text and a draft id, save the session id and the idea, copy nothing, and exit 0. WHEN
     `rad-run draft --draft <id> --answer <text>` runs THE command SHALL resume that session with the answer and
     a note that no further question may be asked, and continue as for a first reply. IF the resumed session
     asks again THEN the status SHALL be `second-question`, nothing SHALL be copied and the exit SHALL be 1.
     `--answer` for an unknown draft SHALL refuse `no-draft`; for a draft with no pending question or one already
     answered, `no-question`.
The result
R7.  WHEN the session ends it SHALL be checked against the clone: every added, modified, deleted or renamed path
     SHALL be the spec path or a new file covered by the written spec's own `Frozen:` list. IF any other path
     changed (including any change to a file that exists in HEAD) THEN the command SHALL refuse `out-of-bounds`,
     naming each such path, copy nothing and exit 1. IF no spec was written THEN it SHALL refuse `no-spec`.
R8.  WHEN the check passes THE command SHALL copy the spec and its frozen files to the same paths in the
     repository's working tree, stage and commit nothing, run the static lint on the copied spec without executing
     any check, and print status `drafted` with the spec path, the files, the lint problems and the session's cost.
     It SHALL exit 0 when the lint is clean and 1 otherwise; the files stay in either case.
R9.  IF the session does not complete (ceiling, timeout, session error) THEN the command SHALL print the session's
     outcome as the status, copy the in-bounds files that exist so the human can see the partial work, never
     overwrite anything, exit 1, and start no run.
R10. THE draft ceiling SHALL be `draft: { usd, minutes }` in the runner config, positive numbers. A loader that
     reads only claudePath, model, timeOnly, runsRoot and draft SHALL fail naming a bad or missing key; the shipped
     value SHALL be 2 dollars and 15 minutes.
R11. THE command SHALL NOT approve, start, run, commit, push or append to any event log, and SHALL keep the
     session's stream and state under `<runsRoot>/<repo>-<hash>/drafts/<draftId>/`, never inside `.git`.

## Edge cases   (input -> expected, each tied to a rule)
E1.  {empty} empty or whitespace-only idea, or no `--idea` -> usage error, exit 2, no session started, nothing written  (R1)
E2.  {missing} the session wrote no spec -> `no-spec`, exit 1; `--answer` for an unknown draft id -> `no-draft`         (R6, R7)
E3.  {zero} `draft.usd` or `draft.minutes` of 0 or negative -> the config does not load, naming the key, exit 2          (R10)
E4.  {non-array} `draft` is an array or a string -> the config does not load; `--idea` repeated is a usage error          (R1, R10)
E5.  the spec path already exists -> `exists`, no session started, nothing changed; so does an existing frozen target    (R2)
E6.  `--spec ../x.md`, an absolute path outside the repo, or `.git/x.md` -> usage error, exit 2                          (R2)
E7.  the session is started with exactly Read, Glob, Grep and Write, `--restricted`, the configured model and the
     native budget flag set to the draft ceiling; its environment carries no token variable                              (R3)
E8.  the session runs in a clone under `runsRoot`, not in the repository: files it writes appear in the repository
     only after the check passes                                                                                         (R3, R8)
E9.  a spec with an event log is absent from the clone; one the idea names by path is present; untracked files
     and `reports/` are absent                                                                                           (R4)
E10. the prompt contains the idea, the spec path and the template, and the question rule; the default slug is built
     from the first six words of the idea and `--spec` overrides it                                                      (R5, R1)
E11. an ambiguous idea: the fake replies `QUESTION: ...` -> status `question`, draft id, text, exit 0, nothing copied     (R6)
E12. `--draft <id> --answer ...` resumes the same session id with the answer in the prompt, and a finished draft is
     copied as for a first reply                                                                                         (R6, R8)
E13. the resumed session asks again -> `second-question`, exit 1, nothing copied; answering the same draft a second
     time -> `no-question`                                                                                               (R6)
E14. an unambiguous idea -> no question, `drafted` in one invocation                                                      (R6, R8)
E15. the session also edits a tracked file, deletes one, or writes an unrelated new file -> `out-of-bounds` naming
     those paths, nothing copied (the spec and frozen files it also wrote are not copied either)                         (R7)
E16. the spec's `Frozen:` list does not cover a test file the session wrote -> `out-of-bounds` naming it                 (R7)
E17. a frozen file that would replace a file existing in HEAD -> `out-of-bounds`, not copied                            (R7)
E18. a clean draft: spec and frozen files copied, working tree shows them untracked, nothing staged or committed,
     lint clean -> exit 0, `drafted`                                                                                     (R8, R11)
E19. a draft whose spec fails the static lint -> files still copied, lint problems listed, exit 1                         (R8)
E20. the session times out or exceeds its budget -> status is its outcome, in-bounds partial files copied, exit 1,
     nothing started; a partial with an out-of-bounds path copies nothing                                                (R9, R7)
E21. the shipped config has `draft` 2 and 15; a loader given a config lacking claudePath ignores nothing it needs
     and fails naming it                                                                                                 (R10)
E22. after any draft the event logs, refs and index are unchanged, and the draft directory holds the stream and
     state under `runsRoot`                                                                                              (R11)
E23. one real session with the real `claude`, on a scratch repository and a one-line idea, produces a spec the
     static lint accepts or a single question; the repository is unchanged except for the copied files                   (R3, R6, R8)

## Checks   (frozen at the run snapshot; the model may add tests, never edit or delete Frozen files)
Test titles carry rule/edge tags, e.g. `test('[R7][E15] a tracked-file edit makes the draft out-of-bounds', ...)`.
C1  [R1,R2,E1,E4,E5,E6,E10]: node --test --test-name-pattern='\[R1\]|\[R2\]' v3/test/
C2  [R3,R4,E7,E8,E9]: node --test --test-name-pattern='\[R3\]|\[R4\]' v3/test/
C3  [R5,E10]: node --test --test-name-pattern='\[R5\]' v3/test/
C4  [R6,E2,E11,E12,E13,E14]: node --test --test-name-pattern='\[R6\]' v3/test/
C5  [R7,R8,E2,E15,E16,E17,E18,E19]: node --test --test-name-pattern='\[R7\]|\[R8\]' v3/test/
C6  [R9,R10,R11,E3,E20,E21,E22]: node --test --test-name-pattern='\[R9\]|\[R10\]|\[R11\]' v3/test/

## Done
All checks pass. Scope clean. No frozen file modified. This spec lints clean under v3's own lint. The M2 gate
passes on this delivery within the review budget. In a scratch repository with the real `claude`, one
`rad-run draft` of a one-line idea ends either in a single question that `--answer` resolves, or in a drafted spec and
red tests left uncommitted in the working tree; the spec passes `rad-lint`, and nothing else in the repository changed.
