# AGENTS.md

Conventions for every coding agent working in this repository. Codex reads this file
natively; Claude Code loads it through the `@AGENTS.md` import in `CLAUDE.md`.

## What this repository is

RAD turns a one-line idea into a spec, runs one model session against the spec's frozen
checks, and lets a human land the result as one squashed commit on `main`. Read
`README.md` for the flow and `docs/rad-v3-prd.md` for the rules.

## Stack and tests

Node, with `node:test` and no dependencies. Run the whole suite with:

```bash
node --test v3/test/
```

Run one spec's check with the command in that spec's Checks section, for example
`node --test --test-name-pattern="\[R1\]" v3/test/<file>.test.js`.

## Layout

- `v3/bin/`: the commands (`rad`, `rad-run`, `rad-gate`, `rad-lint`, `rad-install`, `rad-review-minutes`).
- `v3/src/`: the code. `v3/prompt/`: model prompts. `v3/templates/`: the spec template.
- `v3/test/`: the tests. `v3/gate.config.json` and `v3/run.config.json`: limits.
- `docs/specs/`: approved specs. `docs/rad-v3-*.md`: the PRD, the install guide and milestone notes.
- `.rad/skills/rad/SKILL.md`: the source of the `/rad` skill.

## Rules for this repository

- Every behavior change ships a test in the same commit. A change with nothing to test says so explicitly.
- Use intent-revealing names. Magic values become named constants at the top of the file.
  Comments state constraints, not narration.
- Never swallow errors. Every catch either rethrows, exits non-zero, or logs the reason with context.
  Fail closed at every gate or check boundary.
- Name edge cases before implementing (empty input, missing field, zero, non-array) and give each
  its own test.
- Never commit secrets, tokens, or credentials.
- Never assume a library exists. Use only what the package file lists; v3 has no dependencies.

## Process rules

- Work comes from an approved spec in `docs/specs/`. Stay inside its Scope. Its Frozen files are
  restored at the end, so do not edit them.
- Landing a run is the human's step. An agent runs `rad-run approve` only after the human has said yes to that spec in the conversation, never runs `rad-run land`, and never pushes.
- A red snapshot commit (a spec with its failing tests) is never pushed. `land` pushes it together
  with the change.
- `v3/` is a protected path, as are `.rad/`, `.claude/`, `.codex/` and `.agents/skills/`. A spec
  whose Scope touches one is always normal size, so it needs approval.
- The `/rad` skill exists as two copies kept by hand, `.claude/skills/rad/SKILL.md` and
  `.agents/skills/rad/SKILL.md`. Both must match `.rad/skills/rad/SKILL.md` in body; only the front matter and the arguments placeholder differ.
- If a spec is wrong or cannot be done, stop with `rad blocked "<reason>"` rather than guessing.
