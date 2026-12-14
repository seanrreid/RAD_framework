# RAD v3 M5d: the /rad skill
Size: normal   # computed: Scope names protected paths (.rad/, .claude/)

Intent: The maintainer wants to type `/rad "<one-line idea>"` in Claude Code, or invoke the same skill in Codex, and
get a drafted spec and red tests to review (PRD R1, R24). The drafting itself is done by `rad-run draft` (M5c); this
milestone adds the thin agent-facing skill that calls it. It is written once, as a source skill under `.rad/skills/`,
and the repository's generator produces the Claude and Codex copies, so neither is hand-edited and the drift check
covers both. This is also the first real v3 run on this repository, through the whole pipeline. "Good" = the skill
tells an agent exactly how to run the draft command, relay the single question, and report the result; it can never
be read as permission to approve, start, run, commit or push anything; and the generated copies match the source.

Non-goals:
- Changing `rad-run draft`, the generator, the harness or any existing skill.
- A `/rad-run`, `/rad-land` or approve skill. Approving, starting, running and landing stay explicit commands the
  maintainer types.
- Renaming `v3/` or moving `rad-run`; the skill names `v3/bin/rad-run` and the switchover spec updates it.
- A namespaced Claude command: the generator only allows `<subdir>/<file>` commands, so this is a `skill` target,
  which Claude Code invokes as `/rad`.

Scope: .rad/skills/rad/SKILL.md, .claude/skills/rad/SKILL.md, .agents/skills/rad/SKILL.md
Deletes: none
Frozen: v3/test/radskill.test.js
Budget: default
Assumptions:
- The source follows the format of the existing skills: frontmatter keys `name`, `description` and `targets` only,
  `targets` being `claude: skill` and `codex: skill`; the generator rejects anything else. The generated files are
  produced by `node harness/cli.js generate` and never edited by hand.
- The user's text after the skill name arrives through the generator's `{{args}}` token, which the generator
  replaces per agent.
- The skill is run from the repository root, where `v3/bin/rad-run` resolves.
- The frozen test wording checks are deliberately loose (case-insensitive patterns) so any clear phrasing passes.
- The run's gate runs the frozen test with the repository's own generator; no network is needed.
Credentials: none

## Rules   (what must be true, never how)
The source
R1.  THE skill source `.rad/skills/rad/SKILL.md` SHALL exist with frontmatter keys `name` (`rad`), a non-empty
     `description`, and `targets` of `claude: skill` and `codex: skill`, and no other frontmatter key, and its body
     SHALL contain the generator's `{{args}}` token.
R2.  THE generated copies `.claude/skills/rad/SKILL.md` and `.agents/skills/rad/SKILL.md` SHALL exist and
     `node harness/cli.js generate --check` SHALL pass: the outputs match their sources exactly.
What it tells the agent
R3.  THE skill body SHALL tell the agent to run `v3/bin/rad-run draft --idea` with the user's text, and, when the
     result is a question, to put the question to the user word for word and then run
     `v3/bin/rad-run draft --draft <id> --answer` with the user's reply.
R4.  THE skill body SHALL tell the agent not to answer the question itself and not to ask more than that one
     question.
R5.  THE skill body SHALL tell the agent how to report each result: `drafted` (the spec path, the files, any lint
     problems verbatim, and that the files are uncommitted in the working tree for the maintainer to read),
     `out-of-bounds` and `exists` (the paths named), `second-question`, and a stopped draft (`timeout`, `over-budget`
     and the like, with the partial files).
R6.  THE skill body SHALL NOT contain any of `rad-run approve`, `rad-run start`, `rad-run run`, `rad-run land`,
     `git commit`, `git push` or `gh `, and SHALL tell the agent that approving, starting, running and landing are
     the maintainer's own steps, never the agent's.

## Edge cases   (input -> expected, each tied to a rule)
E1.  {empty} the user gives no idea (empty `{{args}}`) -> the skill tells the agent to ask for one idea and not
     run the command                                                                                         (R3)
E2.  {missing} the source lacks `description`, `targets` or the `{{args}}` token -> the test names the missing
     part                                                                                                   (R1)
E3.  an extra frontmatter key, such as `version`, in the source -> fails                                      (R1)
E4.  the generated Claude or Codex copy is missing or differs from what the generator produces -> fails        (R2)
E5.  the body names any forbidden command, in any letter case -> fails                                        (R6)
E6.  the body does not tell the agent to relay the question verbatim, or to answer it itself -> fails          (R3, R4)
E7.  the body leaves out one of the result kinds of R5 -> fails                                               (R5)
N/A {zero}: nothing here takes a number.
N/A {non-array}: nothing here takes a list.

## Checks   (frozen at the run snapshot; the model may add tests, never edit or delete Frozen files)
Test titles carry rule/edge tags, e.g. `test('[R6][E5] no forbidden command appears', ...)`.
C1  [R1,E2,E3]: node --test --test-name-pattern='\[R1\]' v3/test/radskill.test.js
C2  [R2,E4]: node --test --test-name-pattern='\[R2\]' v3/test/radskill.test.js
C3  [R3,R4,E1,E6]: node --test --test-name-pattern='\[R3\]|\[R4\]' v3/test/radskill.test.js
C4  [R5,E7]: node --test --test-name-pattern='\[R5\]' v3/test/radskill.test.js
C5  [R6,E5]: node --test --test-name-pattern='\[R6\]' v3/test/radskill.test.js

## Done
All checks pass. Scope clean. No frozen file modified. This spec lints clean under v3's own lint. The M2 gate
passes on this delivery within the review budget. The delivery came from a real `rad-run run` on this repository,
its `evidence.md` was read, and `rad-run land` put it on `main`. `/rad` appears in Claude Code and
`node harness/cli.js generate --check` passes.
